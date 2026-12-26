import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../functions/_shared/auth";
import { getUserById } from "../functions/_shared/db";
import { codexAccessPermission, defaultRolePermissions, permissionSeeds } from "../functions/_shared/permissionCatalog";
import { loadEffectivePermissionKeys } from "../functions/_shared/permissions";
import { requireSamlIdentity } from "../functions/_shared/samlAccess";
import type { Env, UserRow } from "../functions/_shared/types";
import { onRequestGet, onRequestPatch } from "../functions/api/admin/users/[id]/permissions";

// Run real D1 SQL against an isolated SQLite database, including the admin API.
function d1(db: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      let args: SQLInputValue[] = [];
      return {
        bind(...values: SQLInputValue[]) { args = values; return this; },
        first() { return statement.get(...args) ?? null; },
        all() { return { results: statement.all(...args) }; },
        run() { return statement.run(...args); },
      };
    },
    batch(statements: { run(): unknown }[]) { return statements.map((statement) => statement.run()); },
  } as unknown as D1Database;
}

describe("OpenAI workspace sign-in eligibility", () => {
  let db: DatabaseSync;
  let env: Env;
  let user: UserRow;
  const email = "test.user@chemvault.science";

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    for (const path of ["schema.sql", "migrations/002_permissions_mail_system.sql", "migrations/003_external_identities_sso.sql", "migrations/015_openai_saml.sql"]) {
      db.exec(readFileSync(`db/${path}`, "utf8"));
    }
    db.exec(`
      INSERT INTO users (id,email,password_hash,name,system_role,created_at,updated_at)
      VALUES ('target','signup@example.org','unused','Member','user','2026','2026'),
             ('actor','operator@example.org','unused','Admin','owner','2026','2026');
      INSERT INTO mail_accounts (id,user_id,mail_address,created_at,updated_at)
      VALUES ('mail','target','${email}','2026','2026');
      INSERT INTO external_identities (id,user_id,provider,provider_user_id,provider_email,metadata,created_at,updated_at)
      VALUES ('ext','target','chemvault_mail','mail-user-1','${email}','{"source":"mail_password_binding"}','2026','2026');
    `);
    env = { DB: d1(db), JWT_SECRET: crypto.randomUUID() };
    user = (await getUserById(env.DB, "target"))!;
  });

  afterEach(() => db.close());

  function grant() {
    db.exec(`INSERT INTO user_permissions (id,user_id,permission_key,effect,granted_by,created_at)
             VALUES ('grant','target','codex.access','allow','actor','2026')`);
  }

  async function admin(effect?: "allow" | "deny" | "unchanged", expectedSamlMailbox = email) {
    const url = "https://user.chemvault.science/api/admin/users/target/permissions";
    const session = await createSession({ env, request: new Request(url), userId: "actor" });
    const request = new Request(url, {
      headers: { cookie: `chemvault_session=${session.token}`, "content-type": "application/json" },
      method: effect ? "PATCH" : "GET",
      body: effect ? JSON.stringify({
        permissions: effect === "unchanged" ? [] : [{ key: codexAccessPermission, effect }],
        pages: [],
        samlOnly: effect !== "unchanged",
        expectedSamlMailbox,
        samlMailbox: "untrusted@chemvault.science",
      }) : undefined,
    });
    return await (effect ? onRequestPatch : onRequestGet)({ env, request, params: { id: "target" } } as never) as Response;
  }

  it("shows one dedicated permission and lets admins grant and revoke without changing the address", async () => {
    const definition = permissionSeeds.find((item) => item.key === codexAccessPermission);
    expect(definition).toBeDefined();
    expect(db.prepare("SELECT key, name, description, category FROM permissions WHERE key = ?").get(codexAccessPermission)).toEqual(definition);
    for (const keys of Object.values(defaultRolePermissions)) expect(keys).not.toContain(codexAccessPermission);
    await expect((await admin()).json()).resolves.toMatchObject({ samlMailbox: email, canManageSaml: true });
    expect((await admin("allow")).status).toBe(200);
    await expect(requireSamlIdentity(env, user)).resolves.toEqual({ email });
    expect((await admin("unchanged")).status).toBe(200);
    await expect(requireSamlIdentity(env, user)).resolves.toEqual({ email });
    expect((await admin("deny")).status).toBe(200);
    await expect(requireSamlIdentity(env, user)).rejects.toMatchObject({ status: 403 });
  });

  it("refuses a delegated user viewer and rejects an unverified grant", async () => {
    db.exec(`UPDATE users SET system_role='user' WHERE id='actor';
             INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at)
             VALUES ('view','actor','admin:users:view','allow','2026')`);
    expect((await admin("allow")).status).toBe(403);
    db.exec("UPDATE users SET system_role='owner' WHERE id='actor'; DELETE FROM external_identities");
    expect((await admin("allow")).status).toBe(400);
    expect(db.prepare("SELECT id FROM user_permissions WHERE user_id='target'").get()).toBeUndefined();
  });

  it("rejects stale mailbox approvals and preserves unrelated permissions on an SSO-only save", async () => {
    db.exec("INSERT INTO user_permissions(id,user_id,permission_key,effect,created_at) VALUES('other','target','api:read','allow','2026')");
    expect((await admin("allow", "old@chemvault.science")).status).toBe(409);
    expect((await admin("allow")).status).toBe(200);
    expect((await admin("deny")).status).toBe(200);
    expect(db.prepare("SELECT effect FROM user_permissions WHERE id='other'").get()).toEqual({ effect: "allow" });
  });

  it("requires individual grants for all roles, and honors role denies", async () => {
    for (const system_role of ["owner", "super_admin", "admin", "user"] as const) {
      db.prepare("INSERT INTO role_permissions (id,system_role,permission_key,effect,created_at) VALUES (?,?,'codex.access','allow','2026')").run(system_role, system_role);
      const account = { ...user, system_role };
      expect(await loadEffectivePermissionKeys(env.DB, account)).not.toContain(codexAccessPermission);
      await expect(requireSamlIdentity(env, account)).rejects.toMatchObject({ status: 403 });
    }
    grant();
    const owner = { ...user, system_role: "owner" as const };
    expect(await loadEffectivePermissionKeys(env.DB, owner)).toContain(codexAccessPermission);
    await expect(requireSamlIdentity(env, owner)).resolves.toEqual({ email });
    db.exec("UPDATE role_permissions SET effect='deny' WHERE permission_key='codex.access'");
    await expect(requireSamlIdentity(env, owner)).rejects.toMatchObject({ status: 403 });
  });

  it("never treats an auto-linked local registration as a verified Mail user", async () => {
    grant();
    db.exec("UPDATE external_identities SET metadata=NULL");
    await expect(requireSamlIdentity(env, { ...user, email })).rejects.toMatchObject({ status: 403 });
    await expect(requireSamlIdentity(env, { ...user, email, source: "mail_system" })).resolves.toEqual({ email });
  });

  it.each([
    "DELETE FROM external_identities",
    "UPDATE external_identities SET metadata='bad json'",
    "UPDATE external_identities SET provider_user_id=NULL",
    "UPDATE external_identities SET provider='google'",
    "UPDATE external_identities SET user_id='actor'",
    "UPDATE external_identities SET provider_email='other@chemvault.science'",
    "UPDATE mail_accounts SET mail_status='disabled'",
    "UPDATE mail_accounts SET mail_status='suspended'",
    "UPDATE mail_accounts SET mail_status='deleted'",
    "UPDATE mail_accounts SET can_login_mail=0",
    "UPDATE mail_accounts SET mail_address='x@other.org'; UPDATE external_identities SET provider_email='x@other.org'",
    "UPDATE mail_accounts SET mail_address='a@b@chemvault.science'; UPDATE external_identities SET provider_email='a@b@chemvault.science'",
    "INSERT INTO mail_accounts (id,user_id,mail_address,created_at,updated_at) VALUES ('other','target','two@chemvault.science','2026','2026')",
  ])("refuses inactive, ambiguous or untrusted mail bindings after %s", async (change) => {
    grant();
    db.exec(change);
    await expect(requireSamlIdentity(env, user)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
  });

  it.each([
    "DELETE FROM mail_accounts",
    "UPDATE mail_accounts SET mail_status='deleted'",
    "UPDATE mail_accounts SET user_id='actor'",
    "UPDATE mail_accounts SET mail_address='new@chemvault.science'",
    "DELETE FROM external_identities",
    "UPDATE external_identities SET provider_user_id='mail-user-2'",
    "UPDATE external_identities SET provider_user_id=NULL",
    "UPDATE external_identities SET provider='google'",
    "UPDATE external_identities SET user_id='actor'",
    "UPDATE external_identities SET provider_email='new@chemvault.science'",
  ])("revokes only the original mailbox's allow on %s", (change) => {
    grant();
    db.exec(`INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at)
             VALUES ('other','target','api:read','allow','2026'), ('other-user','actor','codex.access','allow','2026')`);
    db.exec("SAVEPOINT before_change");
    db.exec(change);
    expect(db.prepare("SELECT id FROM user_permissions ORDER BY id").all()).toEqual([{ id: "other" }, { id: "other-user" }]);
    db.exec("ROLLBACK TO before_change; UPDATE user_permissions SET effect='deny' WHERE id='grant'");
    db.exec(change);
    expect(db.prepare("SELECT effect FROM user_permissions WHERE id='grant'").get()).toEqual({ effect: "deny" });
  });

  it("keeps a grant across repeated migrations and routine syncs of unchanged identity values", async () => {
    grant();
    db.exec(readFileSync("db/migrations/015_openai_saml.sql", "utf8"));
    db.exec(`
      UPDATE mail_accounts SET mail_address=mail_address, user_id=user_id, mail_status='active', mail_display_name='Member';
      UPDATE external_identities SET user_id=user_id, provider=provider, provider_email=provider_email, provider_user_id=provider_user_id;
      INSERT INTO external_identities (id,user_id,provider,provider_user_id,provider_email,created_at,updated_at)
      VALUES ('oauth','target','google','other','${email}','2026','2026');
      DELETE FROM external_identities WHERE provider='google';
    `);
    await expect(requireSamlIdentity(env, user)).resolves.toEqual({ email });
  });

  it("checks local and global user status before issuing", async () => {
    grant();
    await expect(requireSamlIdentity(env, { ...user, status: "suspended" })).rejects.toMatchObject({ status: 403 });
    await expect(requireSamlIdentity(env, { ...user, global_status: "deletion_pending" })).rejects.toMatchObject({ status: 403 });
  });
});
