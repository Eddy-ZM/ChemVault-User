import {
  mailboxReadOnlyReason,
  matchingMailTarget,
  readMailPayload,
  requireMailAdmin,
  requireMailboxTarget,
  validateMailInput,
  writeMailbox,
} from "../../../_shared/adminMail";
import { parseMailboxFields } from "../../../_shared/adminMailValidation";
import { toPublicMailAccount } from "../../../_shared/permissions";
import { ApiError, handleApi, jsonResponse } from "../../../_shared/responses";
import { randomId } from "../../../_shared/security";
import type { Env, MailAccountRow, SystemRole } from "../../../_shared/types";

interface MailListRow extends MailAccountRow {
  user_email: string;
  user_name: string;
  user_role: SystemRole;
  user_status: string;
  user_global_status: string;
  user_updated_at: string;
  mailbox_count: number;
}

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { user: actor, canEdit } = await requireMailAdmin(env, request, "view");
    const params = new URL(request.url).searchParams;
    const search = (params.get("q") || "").trim().toLowerCase();
    const status = (params.get("status") || "").trim();
    const userId = (params.get("userId") || "").trim();
    const limit = Number(params.get("limit") ?? 200);
    const offset = Number(params.get("offset") ?? 0);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new ApiError("VALIDATION_ERROR", "Choose 1–200 mailboxes and a non-negative offset.");
    }

    const userScope = "u.status != 'deleted' AND COALESCE(u.global_status, u.status) != 'deleted'";
    const userColumns = `u.email AS user_email, u.name AS user_name,
      COALESCE(u.system_role, 'user') AS user_role, u.status AS user_status,
      COALESCE(u.global_status, u.status) AS user_global_status, u.updated_at AS user_updated_at,
      (SELECT COUNT(*) FROM mail_accounts related
        WHERE related.user_id = u.id AND related.mail_status != 'deleted') AS mailbox_count`;
    const scope = `FROM mail_accounts m JOIN users u ON u.id = m.user_id
      WHERE m.mail_status != 'deleted' AND ${userScope}
        AND (? = '' OR instr(lower(m.mail_address), ?) OR instr(lower(u.email), ?) OR instr(lower(u.name), ?)
          OR instr(lower(COALESCE(m.mail_display_name, '')), ?) OR instr(lower(COALESCE(m.aliases, '')), ?))
        AND (? = '' OR m.mail_status = ?) AND (? = '' OR m.user_id = ?)`;
    const values = [search, search, search, search, search, search, status, status, userId, userId];
    // Filtering a single mailbox must not hide its other links in the count.
    const [rows, total, main] = await env.DB.batch<MailListRow & { total: number }>([
      env.DB.prepare(`SELECT m.*, ${userColumns}
        ${scope} ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?`).bind(...values, limit, offset),
      env.DB.prepare(`SELECT COUNT(*) AS total ${scope}`).bind(...values),
      ...(userId ? [env.DB.prepare(`SELECT u.id AS user_id, ${userColumns}
        FROM users u WHERE u.id = ? AND ${userScope}`).bind(userId)] : []),
    ]);
    const target = main?.results[0];

    return jsonResponse(request, {
      accounts: rows.results.map((row) => ({
        ...toPublicMailAccount(row),
        user: { email: row.user_email, name: row.user_name },
        userUpdatedAt: row.user_updated_at,
        mailboxCount: row.mailbox_count,
        readOnlyReason: mailboxReadOnlyReason(actor.system_role, row.user_role, row.user_status, row.user_global_status),
      })),
      mainAccount: target ? {
        id: target.user_id, email: target.user_email, updatedAt: target.user_updated_at, mailCount: target.mailbox_count,
        readOnlyReason: mailboxReadOnlyReason(actor.system_role, target.user_role, target.user_status, target.user_global_status),
      } : null,
      total: total.results[0].total,
      limit,
      offset,
      canEdit,
    }, { headers: { "Cache-Control": "no-store" } });
  });

export const onRequestPost: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { user: actor } = await requireMailAdmin(env, request, "edit");
    const payload = await readMailPayload(request);
    const fields = validateMailInput(() => parseMailboxFields(payload));
    if (typeof payload.userId !== "string" || !payload.userId.trim()) {
      throw new ApiError("VALIDATION_ERROR", "Select a main account.");
    }
    const count = payload.expectedMailboxCount;
    if (count !== undefined && (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)) {
      throw new ApiError("VALIDATION_ERROR", "Invalid mailbox count.");
    }
    const target = await requireMailboxTarget(env.DB, actor, payload.userId, payload);
    const id = randomId("mail");
    const now = new Date().toISOString();
    const guard = matchingMailTarget(target, actor);
    const statement = env.DB.prepare(`INSERT INTO mail_accounts (
        id, user_id, mail_address, mail_display_name, mail_role, mail_status,
        can_send, can_receive, can_login_mail, mailbox_quota_mb, aliases, created_at, updated_at
      ) SELECT ?, ?, ?, ?, 'mailbox_user', ?, 1, 1, 1, ?, ?, ?, ?
        WHERE ${guard.sql}
          AND (? IS NULL OR (SELECT COUNT(*) FROM mail_accounts WHERE user_id = ? AND mail_status != 'deleted') = ?)
      RETURNING *`)
      .bind(id, target.id, fields.mailAddress, fields.displayName, fields.mailStatus, fields.mailboxQuotaMb,
        JSON.stringify(fields.aliases), now, now, ...guard.values, count ?? null, target.id, count ?? null);
    const account = await writeMailbox({
      db: env.DB, statement, request, actor, target, action: "create", id,
      details: { mailRuntimeAuthority: "mail_role", mailStatus: fields.mailStatus, mailboxQuotaMb: fields.mailboxQuotaMb },
    });
    return jsonResponse(request, { account }, { status: 201 });
  });
