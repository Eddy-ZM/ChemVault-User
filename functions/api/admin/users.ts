import {
  accountAuditStatement,
  assertActorCanCreateSystemRole,
  parseAdminCreateUserPayload,
  requireUserWrites,
  type AdminCreateMailboxPayload,
} from "../../_shared/adminUsers";
import { mailAuthority } from "../../_shared/adminMail";
import { isMailRecord, parseMailboxFields } from "../../_shared/adminMailValidation";
import { getUserByEmail, publicUserColumns, toPublicUser } from "../../_shared/db";
import { requireAdmin, toPublicMailAccount } from "../../_shared/permissions";
import { ApiError, handleApi, jsonResponse, readJson } from "../../_shared/responses";
import { hashPassword, randomId } from "../../_shared/security";
import type { Env, MailAccountRow, UserRow } from "../../_shared/types";

function pageNumber(value: string | null, fallback: number) {
  if (value === null) return fallback;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new ApiError("VALIDATION_ERROR", "Page and page size must be positive whole numbers.", 400);
  }
  return Number(value);
}

const currentAccount = "users.status != 'deleted' AND COALESCE(users.global_status, users.status) != 'deleted'";
const mailboxWhere = `mail_accounts.user_id = users.id AND mail_status != 'deleted' AND ${currentAccount}`;
const latestMailbox = `FROM mail_accounts WHERE ${mailboxWhere} ORDER BY created_at DESC, id DESC LIMIT 1`;
const accountStatus = `CASE
  WHEN 'deleted' IN (status, global_status) THEN 'deleted'
  WHEN 'deletion_pending' IN (status, global_status) THEN 'deletion_pending'
  WHEN 'suspended' IN (status, global_status) THEN 'suspended'
  WHEN 'disabled' IN (status, global_status) THEN 'disabled'
  ELSE COALESCE(global_status, status, 'active') END`;

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { user } = await requireAdmin(env, request);
    const { canView } = await mailAuthority(env.DB, user);
    const params = new URL(request.url).searchParams;
    const search = params.get("q")?.trim().toLowerCase();
    const role = params.get("role")?.trim();
    const systemRole = params.get("systemRole")?.trim();
    const status = params.get("status")?.trim();
    const mail = params.get("mail")?.trim();
    const page = pageNumber(params.get("page"), 1);
    const pageSize = pageNumber(params.get("pageSize"), 200);
    const offset = (page - 1) * pageSize;
    if (pageSize > 200 || !Number.isSafeInteger(offset)) {
      throw new ApiError("VALIDATION_ERROR", "Use up to 200 users per page and a valid page number.", 400);
    }

    const clauses: string[] = [];
    const values: string[] = [];
    if (search) {
      // Treat underscores and percent signs as literal email/name characters.
      clauses.push(`(instr(lower(email), ?) > 0 OR instr(lower(name), ?) > 0 OR
        (? = 'yes' AND EXISTS (SELECT 1 FROM mail_accounts WHERE ${mailboxWhere} AND instr(lower(mail_address), ?) > 0)))`);
      values.push(search, search, canView ? "yes" : "no", search);
    }
    if (role) {
      clauses.push("role = ?");
      values.push(role);
    }
    if (systemRole) {
      clauses.push("COALESCE(system_role, 'user') = ?");
      values.push(systemRole);
    }
    if (status) {
      clauses.push(`${accountStatus} = ?`);
      values.push(status);
    }
    if (mail || params.get("excludeDeleted") === "1") {
      clauses.push(currentAccount);
    }
    if (mail) {
      if (mail !== "assigned" && mail !== "unassigned") {
        throw new ApiError("VALIDATION_ERROR", "Choose assigned or unassigned mailboxes.", 400);
      }
      clauses.push(`${mail === "unassigned" ? "NOT " : ""}EXISTS (SELECT 1 FROM mail_accounts WHERE ${mailboxWhere})`);
    }

    // Count and page share both the predicates and one transactional snapshot.
    const where = clauses.length ? "WHERE " + clauses.join(" AND ") : "";
    type UserListRow = UserRow & { mail_address: string | null; mail_status: string | null; mail_count: number };
    const [count, rows] = await env.DB.batch([
      env.DB.prepare(`SELECT count(*) AS total FROM users ${where}`).bind(...values),
      env.DB.prepare(
        `SELECT ${publicUserColumns},
          (SELECT mail_address ${latestMailbox}) AS mail_address,
          (SELECT mail_status ${latestMailbox}) AS mail_status,
          (SELECT COUNT(*) FROM mail_accounts WHERE ${mailboxWhere}) AS mail_count
         FROM users ${where}
         ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      ).bind(...values, pageSize, offset),
    ]) as [D1Result<{ total: number }>, D1Result<UserListRow>];
    return jsonResponse(request, {
      page, pageSize, total: Number(count.results[0].total),
      users: rows.results.map((row) => ({
        ...toPublicUser(row),
        mailAddress: canView ? row.mail_address : null,
        mailStatus: canView ? row.mail_status : null,
        mailCount: row.mail_count,
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  });

export const onRequestPost: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { user: actor } = await requireAdmin(env, request);
    const input = await readJson<Record<string, unknown>>(request);
    const payload = parseAdminCreateUserPayload(input);
    const guard = await requireUserWrites(env, actor, [
      "admin:users:create",
      ...(payload.role === "admin" || payload.systemRole !== "user" ? ["admin:roles:edit" as const] : []),
      ...(payload.mailAccount ? ["admin:mail:view" as const, "admin:mail:edit" as const] : []),
    ]);
    assertActorCanCreateSystemRole(actor, payload.systemRole);

    const existing = await getUserByEmail(env.DB, payload.email);
    if (existing) {
      throw new ApiError("EMAIL_ALREADY_EXISTS", "An account with this email already exists.", 409);
    }

    if (payload.mailAccount) {
      // Validate the original aliases as well. The legacy parser silently
      // filters invalid values from its normalized result.
      if (!isMailRecord(input.mailAccount)) throw new ApiError("VALIDATION_ERROR", "Provide mailbox details.", 400);
      try {
        const fields = parseMailboxFields(input.mailAccount);
        if (fields.mailStatus !== "active") throw new Error("New mailboxes start active.");
        payload.mailAccount = { ...fields, displayName: fields.displayName || payload.name };
      } catch (error) {
        throw new ApiError("VALIDATION_ERROR", error instanceof Error ? error.message : "Check the mailbox fields.", 400);
      }
      const existingMail = await env.DB
        .prepare(`SELECT id FROM mail_accounts WHERE mail_address = ? LIMIT 1`)
        .bind(payload.mailAccount.mailAddress)
        .first<{ id: string }>();
      if (existingMail) throw new ApiError("VALIDATION_ERROR", "Mail address already exists.", 409);
    }

    const now = new Date().toISOString();
    const passwordSource = payload.password || `${randomId("admin_password")}.${randomId("secret")}`;
    const user: UserRow = {
      id: randomId("user"),
      email: payload.email,
      password_hash: await hashPassword(passwordSource),
      name: payload.name,
      avatar_url: null,
      institution: payload.institution,
      field_of_interest: payload.fieldOfInterest,
      bio: null,
      website: null,
      role: payload.role,
      system_role: payload.systemRole,
      source: "admin_created",
      global_status: payload.status,
      status: payload.status,
      created_at: now,
      updated_at: now,
      last_login_at: null,
    };
    const mailRow = payload.mailAccount ? buildMailRow(user.id, payload.mailAccount, now) : null;

    try {
      const [created] = await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO users (
            id, email, password_hash, name, avatar_url, institution, field_of_interest,
            bio, website, role, system_role, source, global_status, status, created_at, updated_at, last_login_at
          ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`,
        ).bind(
          user.id,
          user.email,
          user.password_hash,
          user.name,
          user.avatar_url,
          user.institution,
          user.field_of_interest,
          user.bio,
          user.website,
          user.role,
          user.system_role,
          user.source,
          user.global_status,
          user.status,
          user.created_at,
          user.updated_at,
          user.last_login_at,
          ...guard.values,
        ),
        accountAuditStatement({
          env, request, actorId: actor.id, targetId: user.id, action: "user.create",
          details: {
            email: user.email, role: user.role, systemRole: user.system_role, status: user.status,
            passwordSet: Boolean(payload.password), mailboxAssigned: Boolean(mailRow),
          },
        }),
        ...defaultConnectedServiceStatements(env, user.id, now),
        ...(mailRow ? [
          mailInsertStatement(env, mailRow),
          accountAuditStatement({
            env, request, actorId: actor.id, targetId: user.id, action: "mail_account.create", mailboxId: mailRow.id,
            details: { mailAddress: mailRow.mail_address, createdWithUser: true, mailRuntimeAuthority: "mail_role" },
          }),
        ] : []),
      ]);
      if (created.meta.changes !== 1) throw new ApiError("FORBIDDEN", "Your access changed. Reload before creating a user.", 403);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.toLowerCase().includes("unique")) {
        throw new ApiError("VALIDATION_ERROR", "User or mailbox already exists.", 409);
      }
      throw error;
    }

    return jsonResponse(
      request,
      {
        user: {
          ...toPublicUser(user),
          mailAddress: mailRow?.mail_address || null,
          mailStatus: mailRow?.mail_status || null,
          mailCount: mailRow ? 1 : 0,
        },
        mailAccount: mailRow ? toPublicMailAccount(mailRow) : null,
      },
      { status: 201 },
    );
  });

function buildMailRow(userId: string, payload: AdminCreateMailboxPayload, now: string): MailAccountRow {
  return {
    id: randomId("mail"),
    user_id: userId,
    mail_address: payload.mailAddress,
    mail_display_name: payload.displayName,
    mail_role: "mailbox_user",
    mail_status: "active",
    can_send: 1,
    can_receive: 1,
    can_login_mail: 1,
    mailbox_quota_mb: payload.mailboxQuotaMb,
    aliases: JSON.stringify(payload.aliases),
    created_at: now,
    updated_at: now,
  };
}

function defaultConnectedServiceStatements(env: Env, userId: string, now: string): D1PreparedStatement[] {
  return [
    ["search", "active"],
    ["extract", "active"],
    ["files", "active"],
    ["molecule", "coming_soon"],
    ["notif", "not_connected"],
  ].map(([service, status]) =>
    env.DB.prepare(
      `INSERT INTO connected_services (id, user_id, service, status, created_at)
       SELECT ?, ?, ?, ?, ? WHERE changes() = 1`,
    ).bind(randomId("svc"), userId, service, status, now),
  );
}

function mailInsertStatement(env: Env, mailRow: MailAccountRow): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO mail_accounts (
      id, user_id, mail_address, mail_display_name, mail_role, mail_status,
      can_send, can_receive, can_login_mail, mailbox_quota_mb, aliases, created_at, updated_at
    ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
  ).bind(
    mailRow.id,
    mailRow.user_id,
    mailRow.mail_address,
    mailRow.mail_display_name,
    mailRow.mail_role,
    mailRow.mail_status,
    mailRow.can_send,
    mailRow.can_receive,
    mailRow.can_login_mail,
    mailRow.mailbox_quota_mb,
    mailRow.aliases,
    mailRow.created_at,
    mailRow.updated_at,
  );
}
