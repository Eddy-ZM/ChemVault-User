import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAdminDatabase } from "./helpers/adminDatabase";
import {
  parseMailUserSyncPayload,
  requireMailSyncSecret,
  syncMailUser,
} from "../functions/_shared/mailUserSync";
import type { Env } from "../functions/_shared/types";

describe("mail user sync", () => {
  it("normalizes mail metadata without granting user-system authority", () => {
    const payload = parseMailUserSyncPayload({
      email: " New.User@ChemVault.Science ",
      mailAddress: " New.User@ChemVault.Science ",
      displayName: "New User",
      mailRole: "mailbox_super",
      canSend: false,
      aliases: [" n.user@chemvault.science ", "not-an-email"],
    });

    expect(payload).toMatchObject({
      primaryEmail: "new.user@chemvault.science",
      mailAddress: "new.user@chemvault.science",
      displayName: "New User",
      mailRole: "mailbox_super",
      mailStatus: "active",
      canSend: false,
      canReceive: true,
      canLoginMail: true,
      aliases: ["n.user@chemvault.science"],
    });
  });

  it("requires the configured mail sync secret", async () => {
    const env = { MAIL_SYSTEM_SYNC_SECRET: "shared-secret" } as Env;
    const okRequest = new Request("https://user.chemvault.science/api/integrations/mail/users/sync", {
      method: "POST",
      headers: { "x-chemvault-sync-secret": "shared-secret" },
    });
    await expect(requireMailSyncSecret(env, okRequest)).resolves.toBeUndefined();

    const badRequest = new Request("https://user.chemvault.science/api/integrations/mail/users/sync", {
      method: "POST",
      headers: { "x-chemvault-sync-secret": "wrong-secret" },
    });
    await expect(requireMailSyncSecret(env, badRequest)).rejects.toThrow("invalid");
  });

  it("accepts the existing mail SSO secret as a deployment fallback", async () => {
    const env = { MAIL_SYSTEM_SSO_SECRET: "sso-secret" } as Env;
    const request = new Request("https://user.chemvault.science/api/integrations/mail/users/sync", {
      method: "POST",
      headers: { authorization: "Bearer sso-secret" },
    });

    await expect(requireMailSyncSecret(env, request)).resolves.toBeUndefined();
  });
});

describe("mail sync ownership", () => {
  const address = "member@chemvault.science";
  const request = new Request("https://user.chemvault.science/api/integrations/mail/users/sync");
  let db: ReturnType<typeof createAdminDatabase>;
  const sync = (overrides: Record<string, unknown> = {}) =>
    syncMailUser({ DB: db } as Env, request, parseMailUserSyncPayload({
      primaryEmail: address, mailAddress: address, sourceUserId: "17", name: "Mail User", ...overrides,
    }));
  const snapshot = async () => Promise.all(["users", "mail_accounts", "external_identities", "connected_services",
    "user_permissions", "service_access", "page_access"].map(async table =>
    (await db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results));
  const addOwner = () => db.exec(`INSERT INTO users
    (id, email, password_hash, name, source, created_at, updated_at)
    VALUES ('owner', 'user@example.org', 'unchanged', 'Original name', 'admin_created', '2026', '2026')`);
  const assign = () => db.exec(`INSERT INTO mail_accounts
    (id, user_id, mail_address, mail_display_name, mailbox_quota_mb, can_send, aliases, created_at, updated_at)
    VALUES ('mail', 'owner', '${address}', 'Original mailbox', 4096, 0, '["alias@chemvault.science"]', '2026', '2026')`);

  beforeEach(() => { db = createAdminDatabase(); });
  afterEach(() => db.close());

  it("reuses an existing user-center owner without changing its permissions, mailbox or login proofs", async () => {
    await addOwner();
    await assign();
    const before = await snapshot();
    for (let i = 0; i < 2; i++) {
      const result = await sync({ mailRole: "mailbox_super", canSend: true });
      expect(result).toMatchObject({
        action: "updated", user: { id: "owner", email: "user@example.org", source: "admin_created" },
        mailAccount: { id: "mail", userId: "owner", mailRole: "mailbox_user", canSend: false,
          mailboxQuotaMb: 4096, aliases: ["alias@chemvault.science"] },
      });
    }
    expect(await snapshot()).toEqual(before);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE target_user_id = 'owner'").first("n")).toBe(2);
  });

  it.each([
    `INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
     VALUES ('second', '${address.toUpperCase()}', 'unused', 'Other', '2026', '2026')`,
    `INSERT INTO external_identities (id, user_id, provider, provider_user_id, provider_email, created_at, updated_at)
     VALUES ('ext', 'owner', 'chemvault_mail', 'different-id', '${address}', '2026', '2026')`,
    `INSERT INTO external_identities (id, user_id, provider, provider_user_id, provider_email, created_at, updated_at)
     VALUES ('ext', 'owner', 'chemvault_mail', '17', 'other@chemvault.science', '2026', '2026')`,
    "UPDATE users SET global_status = 'disabled'",
    "UPDATE mail_accounts SET mail_status = 'deleted'",
  ])("rejects conflicting or inactive ownership without writing (%#)", async (mutate) => {
    await addOwner();
    await assign();
    await db.exec(mutate);
    const before = await snapshot();
    await expect(sync()).rejects.toMatchObject({ status: 409 });
    expect(await snapshot()).toEqual(before);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_logs").first("n")).toBe(0);
  });

  it("does not create or rename a different primary account before reporting an address conflict", async () => {
    await addOwner();
    await assign();
    const before = await snapshot();
    await expect(sync({ primaryEmail: "another@example.org" })).rejects.toMatchObject({ status: 409 });
    expect(await snapshot()).toEqual(before);
  });

  it("creates a Mail-native account only once and still synchronizes its metadata", async () => {
    const first = await sync();
    expect(first).toMatchObject({ action: "created", user: { email: address, source: "mail_system" } });
    expect(await sync({ name: "Renamed", mailboxQuotaMb: 2048 })).toMatchObject({
      action: "updated", user: { id: first.user.id, name: "Renamed" },
      mailAccount: { id: first.mailAccount.id, userId: first.user.id, mailboxQuotaMb: 2048 },
    });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM connected_services").first("n")).toBe(5);
  });

  it("rolls back a new user when the mailbox write fails", async () => {
    await db.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON mail_accounts BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    await expect(sync()).rejects.toThrow(/blocked/);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM users").first("n")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM connected_services").first("n")).toBe(0);
  });

  it("rechecks ownership inside the batch when an admin assigns the mailbox concurrently", async () => {
    await addOwner();
    const batch = db.batch.bind(db);
    let first = true;
    db.batch = async (statements) => {
      if (first) {
        first = false;
        await assign();
      }
      return batch(statements);
    };
    await expect(sync()).rejects.toMatchObject({ status: 409 });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM users").first("n")).toBe(1);
    expect(await db.prepare("SELECT user_id FROM mail_accounts").first("user_id")).toBe("owner");
    expect(await db.prepare("SELECT COUNT(*) AS n FROM connected_services").first("n")).toBe(0);
  });
});
