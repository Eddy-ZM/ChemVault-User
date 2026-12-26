import { requireUser } from "../../_shared/auth";
import { toPublicUser } from "../../_shared/db";
import { bindVerifiedMailAccount, verifyMailSystemPassword, type MailPasswordAuthResult } from "../../_shared/externalAuth";
import { enrichPublicUser, toPublicMailAccount, writeAuditLog } from "../../_shared/permissions";
import { ApiError, handleApi, jsonResponse, readJson } from "../../_shared/responses";
import { randomId } from "../../_shared/security";
import type { Env, MailAccountRow } from "../../_shared/types";
import { normalizeEmail, validateEmail } from "../../_shared/validators";

const mailDomain = "chemvault.science";

function normalizeMailAddress(value: unknown): string {
  const raw = String(value || "").trim().toLowerCase();
  const email = normalizeEmail(raw.includes("@") ? raw : `${raw}@${mailDomain}`);
  if (!validateEmail(email) || !email.endsWith(`@${mailDomain}`)) {
    throw new ApiError("VALIDATION_ERROR", `Enter a valid @${mailDomain} mailbox.`, 400);
  }
  return email;
}

function unavailable(): never {
  throw new ApiError("VALIDATION_ERROR", "This mailbox cannot be verified. Check your linked address or contact an administrator.", 409);
}

async function verifyExisting(env: Env, request: Request, account: MailAccountRow, mail: MailPasswordAuthResult) {
  if (mail.mailAddress !== account.mail_address || !mail.mailUserId?.trim()
    || mail.mailStatus !== "active" || !mail.canLoginMail) unavailable();

  // Recheck ownership after Mail responds. Update proof of ownership only,
  // without changing mailbox settings or transferring an existing identity.
  const now = new Date().toISOString();
  const result = await env.DB.prepare(`
    INSERT INTO external_identities (id, user_id, provider, provider_user_id, provider_email, metadata, created_at, updated_at)
    SELECT ?, m.user_id, 'chemvault_mail', ?, m.mail_address, ?, ?, ?
    FROM mail_accounts m
    WHERE m.id = ? AND m.user_id = ? AND m.mail_address = ? AND m.mail_status = 'active' AND m.can_login_mail = 1
      AND NOT EXISTS (SELECT 1 FROM mail_accounts
                      WHERE user_id = m.user_id AND id <> m.id AND mail_status <> 'deleted')
      AND NOT EXISTS (SELECT 1 FROM external_identities
                      WHERE provider = 'chemvault_mail' AND provider_user_id = ? AND provider_email <> m.mail_address)
    ON CONFLICT(provider, provider_email) DO UPDATE SET
      provider_user_id = excluded.provider_user_id,
      metadata = json_patch(CASE WHEN json_valid(external_identities.metadata) THEN external_identities.metadata ELSE '{}' END,
                            excluded.metadata),
      updated_at = excluded.updated_at
    WHERE external_identities.user_id = excluded.user_id
      AND (external_identities.provider_user_id IS NULL OR external_identities.provider_user_id = excluded.provider_user_id)
  `).bind(
    randomId("ext"), mail.mailUserId, JSON.stringify({ source: "mail_password_binding" }), now, now,
    account.id, account.user_id, account.mail_address, mail.mailUserId,
  ).run();
  if (result.meta.changes !== 1) unavailable();
  await writeAuditLog({
    env, request, actorUserId: account.user_id, targetUserId: account.user_id,
    action: "mail_account.verify", resourceType: "mail_account", resourceId: account.id,
  });
  return toPublicMailAccount(account);
}

export const onRequestPost: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { user } = await requireUser(env, request);
    const payload = await readJson<{ mailAddress?: unknown; password?: unknown; verifyAccountId?: unknown }>(request);
    const mailAddress = normalizeMailAddress(payload.mailAddress);
    const password = typeof payload.password === "string" ? payload.password : "";
    if (!password) throw new ApiError("VALIDATION_ERROR", "ChemVault Mail password is required.", 400);

    if (!env.MAIL_SYSTEM_SSO_SECRET && !env.MAIL_SYSTEM_SYNC_SECRET) {
      throw new ApiError("SSO_NOT_CONFIGURED", "ChemVault Mail binding is not configured.", 501);
    }

    const { results } = await env.DB.prepare(
      "SELECT * FROM mail_accounts WHERE user_id = ? AND mail_status != 'deleted' LIMIT 2",
    ).bind(user.id).all<MailAccountRow>();
    const current = results[0];
    if (payload.verifyAccountId !== undefined && (!current || current.id !== payload.verifyAccountId)) unavailable();
    if (current && (results.length !== 1 || current.mail_address !== mailAddress
      || current.mail_status !== "active" || current.can_login_mail !== 1)) unavailable();

    const mail = await verifyMailSystemPassword(env, mailAddress, password);
    if (!mail) throw new ApiError("UNAUTHORIZED", "ChemVault Mail address or password is incorrect.", 401);

    const mailAccount = current
      ? await verifyExisting(env, request, current, mail)
      : await bindVerifiedMailAccount({ env, request, user, mail });
    return jsonResponse(request, {
      ok: true,
      mailAccount,
      user: { ...toPublicUser(user), ...(await enrichPublicUser(env.DB, user)) },
    });
  });
