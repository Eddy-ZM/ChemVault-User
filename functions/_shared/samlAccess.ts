import { codexAccessPermission } from "./permissionCatalog";
import { evaluatePermission, loadAccessSnapshot } from "./permissions";
import { ApiError } from "./responses";
import type { AuthContext, Env, UserRow } from "./types";
import { isUserActive } from "./userStatus";

export interface MailBinding {
  mail_address: string;
  mail_status: string;
  can_login_mail: number;
  provider_user_id: string | null;
  metadata: string | null;
}

export function canManageSamlAccess(actor: UserRow): boolean {
  // requireAdmin also admits delegated user viewers. Viewing users must not
  // give those accounts the ability to grant workspace sign-in.
  return actor.role === "admin" || ["admin", "super_admin", "owner"].includes(actor.system_role);
}

// The admin editor includes these same bindings in its optimistic check.
// Only internal SQL fragments are permitted here, never request parameters.
export function samlBindingsSql(subject: "?" | "u.id"): string {
  return `SELECT m.mail_address, m.mail_status, m.can_login_mail, i.provider_user_id, i.metadata
            FROM mail_accounts m
            LEFT JOIN external_identities i
              ON i.user_id = m.user_id AND i.provider = 'chemvault_mail' AND i.provider_email = m.mail_address
           WHERE m.user_id = ${subject} AND m.mail_status != 'deleted'
           ORDER BY m.id, i.id LIMIT 2`;
}

export async function loadSamlMailbox(db: D1Database, user: UserRow): Promise<string | null> {
  if (!isUserActive(user)) return null;
  const { results } = await db.prepare(samlBindingsSql("?")).bind(user.id).all<MailBinding>();
  return verifiedSamlMailbox(user, results);
}

export function verifiedSamlMailbox(
  user: Pick<UserRow, "status" | "global_status" | "source" | "email">,
  results: MailBinding[],
): string | null {
  // A manually created mailbox, alias or registration email does not establish
  // ownership. Also reject ambiguous accounts instead of picking the newest.
  if (!isUserActive(user) || results.length !== 1) return null;
  const mail = results[0];
  if (mail.mail_status !== "active" || mail.can_login_mail !== 1 || !mail.provider_user_id?.trim()) return null;
  const email = mail.mail_address;
  if (email.indexOf("@") > 64 || !/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@chemvault\.science$/.test(email)) return null;

  // Mail SSO can auto-link an existing local signup by its unverified email.
  // Only a native Mail account or an explicit Mail password binding suffices.
  if (user.source === "mail_system" && user.email === email) return email;
  try {
    const binding = mail.metadata && JSON.parse(mail.metadata);
    return binding?.source === "mail_password_binding" ? email : null;
  } catch {
    return null;
  }
}

export async function requireSamlIdentity(env: Env, user: UserRow): Promise<{ email: string }> {
  if (isUserActive(user)) {
    const snapshot = await loadAccessSnapshot(env.DB, user);
    if (evaluatePermission(user, snapshot, codexAccessPermission).allowed) {
      const email = await loadSamlMailbox(env.DB, user);
      if (email) return { email };
    }
  }
  throw new ApiError("FORBIDDEN", "OpenAI sign-in requires an individual grant and a verified ChemVault mailbox.", 403);
}

// Recheck the session, account, grant and selected mailbox in the same D1
// transaction as consumption. A stale confirmation must never follow a rebind.
export async function claimSamlRequest(db: D1Database, auth: AuthContext, email: string, hash: string, now: number) {
  const [session, claim] = await db.batch<{ created_at: string }>([
    db.prepare(`SELECT s.created_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      JOIN user_permissions p ON p.user_id = u.id AND p.permission_key = ? AND p.effect = 'allow'
      JOIN mail_accounts m ON m.user_id = u.id AND m.mail_address = ?
      JOIN external_identities i ON i.user_id = u.id AND i.provider = 'chemvault_mail' AND i.provider_email = m.mail_address
      WHERE s.id = ? AND s.user_id = ? AND s.token_hash = ? AND s.expires_at > ?
        AND u.status = 'active' AND COALESCE(u.global_status, u.status) = 'active'
        AND m.mail_status = 'active' AND m.can_login_mail = 1 AND LENGTH(TRIM(i.provider_user_id)) > 0
        AND ((u.source = 'mail_system' AND u.email = m.mail_address)
          OR CASE WHEN json_valid(i.metadata) THEN json_extract(i.metadata, '$.source') END = 'mail_password_binding')
        AND NOT EXISTS (SELECT 1 FROM role_permissions r WHERE r.system_role = COALESCE(u.system_role, 'user')
                        AND r.permission_key = p.permission_key AND r.effect = 'deny')
        AND NOT EXISTS (SELECT 1 FROM mail_accounts other WHERE other.user_id = u.id
                        AND other.mail_status != 'deleted' AND other.id != m.id)`)
      .bind(codexAccessPermission, email, auth.sessionId, auth.user.id, auth.tokenHash, new Date(now).toISOString()),
    db.prepare(`UPDATE saml_requests SET consumed_at = ?, relay_state = NULL
                WHERE flow_hash = ? AND consumed_at IS NULL AND expires_at > ?`).bind(now, hash, now),
  ]);
  if (claim.meta.changes !== 1) throw new ApiError("INVALID_SSO_ASSERTION", "Sign-in already used or expired.", 409);
  const authTime = Date.parse(session.results[0]?.created_at);
  if (!(authTime <= now)) throw new ApiError("FORBIDDEN", "Sign-in eligibility changed.", 403);
  return authTime;
}
