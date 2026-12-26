import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminDatabase } from "./helpers/adminDatabase";
import { upsertMailSsoUser } from "../functions/_shared/externalAuth";
import { loadSamlMailbox } from "../functions/_shared/samlAccess";
import { onRequestPost } from "../functions/api/auth/login";
import type { Env } from "../functions/_shared/types";

const address = "member@chemvault.science";
const assertion = { email: address, mailUserId: "42", name: "Mail handle" };
const url = "https://user.chemvault.science/api/auth/login";

describe("Mail authentication with an existing User Center owner", () => {
  let db: ReturnType<typeof createAdminDatabase>;
  let env: Env;

  beforeEach(async () => {
    db = createAdminDatabase();
    env = { DB: db, JWT_SECRET: crypto.randomUUID(), MAIL_SYSTEM_SYNC_SECRET: crypto.randomUUID() };
    await db.exec(`
      INSERT INTO users (id,email,password_hash,name,source,created_at,updated_at)
        VALUES ('owner','local@example.org','unused','Original','admin_created','2026','2026');
      INSERT INTO mail_accounts (id,user_id,mail_address,mailbox_quota_mb,created_at,updated_at)
        VALUES ('box','owner','${address}',512,'2026','2026');
      INSERT INTO external_identities (id,user_id,provider,provider_email,provider_user_id,metadata,created_at,updated_at)
        VALUES ('link','owner','chemvault_mail','${address}','42','{"source":"admin_mail_merge"}','2026','2026');
    `);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: 200, data: assertion })));
  });
  afterEach(() => { vi.unstubAllGlobals(); db.close(); });
  async function login() {
    const request = new Request(url, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: address, password: "fixture-only" }) });
    return await onRequestPost({ env, request } as never) as Response;
  }
  it("keeps password login and SSO on one owner without changing permissions or mailbox settings", async () => {
    const user = await upsertMailSsoUser(env, assertion);
    expect(user).toMatchObject({ id: "owner", email: "local@example.org", source: "admin_created", name: "Original" });
    expect(await loadSamlMailbox(db, user)).toBeNull();
    const response = await login();
    expect(response.status).toBe(200);
    expect(await db.prepare("SELECT user_id FROM sessions").first("user_id")).toBe("owner");
    expect(await db.prepare("SELECT COUNT(*) n FROM users").first("n")).toBe(1);
    expect(await db.prepare("SELECT mailbox_quota_mb FROM mail_accounts").first("mailbox_quota_mb")).toBe(512);
    expect(await db.prepare("SELECT COUNT(*) n FROM user_permissions").first("n")).toBe(0);
  });
  it.each([
    "DELETE FROM external_identities",
    "UPDATE external_identities SET provider_user_id = 'another'",
    "UPDATE mail_accounts SET can_login_mail = 0",
    "UPDATE mail_accounts SET mail_status = 'disabled'",
    "UPDATE users SET status = 'suspended'",
    "DELETE FROM mail_accounts",
  ])("blocks a stale or unconfirmed link without provisioning another user: %s", async (change) => {
    await db.exec(change);
    await expect(upsertMailSsoUser(env, assertion)).rejects.toMatchObject({ status: 403 });
    expect((await login()).status).toBe(403);
    expect(await db.prepare("SELECT COUNT(*) n FROM users").first("n")).toBe(1);
    expect(await db.prepare("SELECT COUNT(*) n FROM sessions").first("n")).toBe(0);
  });
  it("keeps first-time native Mail SSO working", async () => {
    const native = { ...assertion, email: "new@chemvault.science", mailUserId: "84" };
    const first = await upsertMailSsoUser(env, native);
    expect((await upsertMailSsoUser(env, native)).id).toBe(first.id);
    expect(first.email).toBe(native.email);
  });
});
