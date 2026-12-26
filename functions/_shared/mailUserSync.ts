import { getUserByEmail, getUserById, insertDefaultServices, publicUserColumns, toPublicUser } from "./db";
import { toPublicMailAccount, writeAuditLog } from "./permissions";
import { ApiError } from "./responses";
import { hashPassword, randomId, timingSafeEqualString } from "./security";
import type { Env, MailAccountRow, MailRole, MailStatus, PublicMailAccount, PublicUser, UserRow } from "./types";
import { cleanOptionalText, normalizeEmail, validateEmail, validateMailRole, validateMailStatus } from "./validators";

export interface MailUserSyncPayload {
  primaryEmail: string;
  name: string;
  mailAddress: string;
  displayName: string | null;
  mailRole: MailRole;
  mailStatus: MailStatus;
  canSend: boolean;
  canReceive: boolean;
  canLoginMail: boolean;
  mailboxQuotaMb: number;
  aliases: string[];
  sourceUserId: string | null;
}

export interface MailUserSyncResult {
  action: "created" | "updated";
  user: PublicUser;
  mailAccount: PublicMailAccount;
}

const secretHeader = "x-chemvault-sync-secret";

export async function requireMailSyncSecret(env: Env, request: Request): Promise<void> {
  const expectedSecrets = [env.MAIL_SYSTEM_SYNC_SECRET, env.MAIL_SYSTEM_SSO_SECRET].filter((value): value is string => Boolean(value));
  if (!expectedSecrets.length) throw new ApiError("FORBIDDEN", "Mail system sync is not configured.", 403);

  const authorization = request.headers.get("authorization") || "";
  const bearer = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
  const actual = request.headers.get(secretHeader) || bearer;
  if (!actual) throw new ApiError("UNAUTHORIZED", "Mail system sync secret is required.", 401);

  const matches = await Promise.all(expectedSecrets.map((expected) => timingSafeEqualString(actual, expected)));
  if (!matches.some(Boolean)) {
    throw new ApiError("FORBIDDEN", "Mail system sync secret is invalid.", 403);
  }
}

export function parseMailUserSyncPayload(input: unknown): MailUserSyncPayload {
  const payload = input as Record<string, unknown>;
  const primaryEmail = normalizeEmail(String(payload.primaryEmail || payload.email || ""));
  const mailAddress = normalizeEmail(String(payload.mailAddress || payload.mail_address || primaryEmail));
  const name = cleanOptionalText(payload.name, 160) || cleanOptionalText(payload.displayName, 160) || mailAddress.split("@")[0] || mailAddress;
  const displayName = cleanOptionalText(payload.displayName || payload.mailDisplayName, 160) || name;
  const mailboxQuotaMb = Number(payload.mailboxQuotaMb ?? payload.mailbox_quota_mb ?? 1024);
  const mailRole = validateMailRole(payload.mailRole || payload.mail_role || "mailbox_user");
  const mailStatus = validateMailStatus(payload.mailStatus || payload.mail_status || "active");

  if (!validateEmail(primaryEmail)) throw new ApiError("VALIDATION_ERROR", "A valid primaryEmail is required.", 400);
  if (!validateEmail(mailAddress)) throw new ApiError("VALIDATION_ERROR", "A valid mailAddress is required.", 400);
  if (!Number.isInteger(mailboxQuotaMb) || mailboxQuotaMb < 0) {
    throw new ApiError("VALIDATION_ERROR", "mailboxQuotaMb must be a non-negative integer.", 400);
  }

  return {
    primaryEmail,
    name,
    mailAddress,
    displayName,
    mailRole,
    mailStatus,
    canSend: booleanValue(payload.canSend ?? payload.can_send, true),
    canReceive: booleanValue(payload.canReceive ?? payload.can_receive, true),
    canLoginMail: booleanValue(payload.canLoginMail ?? payload.can_login_mail, true),
    mailboxQuotaMb,
    aliases: parseAliases(payload.aliases),
    sourceUserId: cleanOptionalText(payload.sourceUserId || payload.mailUserId || payload.mail_user_id, 120),
  };
}

export async function syncMailUser(env: Env, request: Request, payload: MailUserSyncPayload): Promise<MailUserSyncResult> {
  const now = new Date().toISOString();
  const db = env.DB;
  const account = await db.prepare("SELECT * FROM mail_accounts WHERE mail_address = ? COLLATE NOCASE LIMIT 1")
    .bind(payload.mailAddress).first<MailAccountRow>();
  const existing = account ? await getUserById(db, account.user_id) : await getUserByEmail(db, payload.primaryEmail);
  if (account && !existing) throw syncConflict();

  const userId = existing?.id ?? randomId("user");
  const guard = ownershipGuard(payload, userId, account);
  const reuseOwner = account && existing && normalizeEmail(existing.email) !== payload.primaryEmail;
  let user: UserRow;
  let mailAccount: MailAccountRow;
  if (reuseOwner) {
    // The Mail service uses the mailbox itself as its primary email. An admin
    // may already have assigned it to a different User Center sign-in address.
    // This read-only resolution is not proof of ownership for authentication.
    if (payload.primaryEmail !== payload.mailAddress || account.mail_status !== "active") throw syncConflict();
    const owner = await db.prepare(`SELECT ${publicUserColumns} FROM users
      WHERE id = ? AND email = ? AND status = 'active' AND COALESCE(global_status, status) = 'active'
        AND ${guard.sql}`).bind(userId, existing.email, ...guard.values).first<UserRow>();
    if (!owner) throw syncConflict();
    user = owner;
    mailAccount = account;
  } else {
    // Recheck both identities at write time. The mailbox write and the user
    // write must commit together, including when another request wins a race.
    const writeUser = existing
      ? db.prepare(`UPDATE users
          SET name = CASE WHEN source = 'mail_system' OR name = '' OR name = email THEN ? ELSE name END,
              updated_at = ?
          WHERE id = ? AND email = ? AND ${guard.sql} RETURNING ${publicUserColumns}`)
        .bind(payload.name, now, userId, existing.email, ...guard.values)
      : db.prepare(`INSERT INTO users (
          id, email, password_hash, name, role, system_role, source, global_status, status, created_at, updated_at
        ) SELECT ?, ?, ?, ?, 'free', 'user', 'mail_system', 'active', 'active', ?, ?
          WHERE ${guard.sql} RETURNING ${publicUserColumns}`)
        .bind(userId, payload.primaryEmail, await hashPassword(`${randomId("mail_sso")}.${randomId("secret")}`),
          payload.name, now, now, ...guard.values);
    const fields = [payload.displayName, payload.mailRole, payload.mailStatus, payload.mailboxQuotaMb,
      JSON.stringify(payload.aliases)];
    const writeMailbox = account
      ? db.prepare(`UPDATE mail_accounts
          SET mail_display_name = ?, mail_role = ?, mail_status = ?, can_send = 1, can_receive = 1,
              can_login_mail = 1, mailbox_quota_mb = ?, aliases = ?, updated_at = ?
          WHERE changes() = 1 AND id = ? AND user_id = ? RETURNING *`)
        .bind(...fields, now, account.id, userId)
      : db.prepare(`INSERT INTO mail_accounts (
          id, user_id, mail_address, mail_display_name, mail_role, mail_status,
          can_send, can_receive, can_login_mail, mailbox_quota_mb, aliases, created_at, updated_at
        ) SELECT ?, ?, ?, ?, ?, ?, 1, 1, 1, ?, ?, ?, ? WHERE changes() = 1 RETURNING *`)
        .bind(randomId("mail"), userId, payload.mailAddress, ...fields, now, now);
    const [users, accounts] = await db.batch([writeUser, writeMailbox]);
    if (!users.results.length || !accounts.results.length) throw syncConflict();
    user = users.results[0] as unknown as UserRow;
    mailAccount = accounts.results[0] as unknown as MailAccountRow;
    if (!existing) await insertDefaultServices(db, userId, now);
  }

  const action = existing ? "updated" : "created";
  await writeAuditLog({
    env,
    request,
    actorUserId: null,
    targetUserId: user.id,
    action: "mail_system.user_sync",
    resourceType: "mail_account",
    resourceId: mailAccount.id,
    details: {
      source: "mail_system",
      sourceUserId: payload.sourceUserId,
      primaryEmail: payload.primaryEmail,
      mailAddress: payload.mailAddress,
      mailRole: mailAccount.mail_role,
      mailStatus: mailAccount.mail_status,
      mailRuntimeAuthority: "mail_role",
      action,
      reusedOwner: Boolean(reuseOwner),
    },
  });

  return { action, user: toPublicUser(user), mailAccount: toPublicMailAccount(mailAccount) };
}

function syncConflict() {
  return new ApiError("VALIDATION_ERROR", "Mail address is already bound to another user.", 409);
}

function ownershipGuard(payload: MailUserSyncPayload, userId: string, account: MailAccountRow | null) {
  const { primaryEmail, mailAddress, sourceUserId } = payload;
  const sql = `NOT EXISTS (
      SELECT 1 FROM users WHERE email COLLATE NOCASE IN (?, ?) AND id <> ?
    ) AND NOT EXISTS (
      SELECT 1 FROM external_identities
      WHERE provider = 'chemvault_mail' AND (provider_email = ? COLLATE NOCASE OR provider_user_id = ?)
        AND (user_id <> ? OR provider_email <> ? COLLATE NOCASE OR provider_user_id <> ?)
    ) AND (SELECT COUNT(*) FROM mail_accounts WHERE mail_address = ? COLLATE NOCASE) = ?
    ${account ? `AND EXISTS (
      SELECT 1 FROM mail_accounts WHERE id = ? AND user_id = ? AND mail_address = ? AND updated_at = ?
    )` : ""}`;
  const values = [
    primaryEmail, mailAddress, userId,
    mailAddress, sourceUserId, userId, mailAddress, sourceUserId,
    mailAddress, account ? 1 : 0,
    ...(account ? [account.id, userId, account.mail_address, account.updated_at] : []),
  ];
  return { sql, values };
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1" || value === "true") return true;
  if (value === 0 || value === "0" || value === "false") return false;
  return fallback;
}

function parseAliases(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => normalizeEmail(item))
    .filter((item) => validateEmail(item))
    .slice(0, 20);
}
