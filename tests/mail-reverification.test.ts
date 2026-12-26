import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../functions/_shared/auth";
import { getUserById } from "../functions/_shared/db";
import { loadSamlMailbox, requireSamlIdentity } from "../functions/_shared/samlAccess";
import type { Env } from "../functions/_shared/types";
import { onRequestPost } from "../functions/api/user/mail-binding";

const url = "https://user.chemvault.science/api/user/mail-binding";
const email = "linked@chemvault.science";
const mail = { email, mailAddress: email, mailUserId: "principal", mailStatus: "active", canLoginMail: true };

function d1(db: DatabaseSync) {
  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      let values: SQLInputValue[] = [];
      return {
        bind(...args: SQLInputValue[]) { values = args; return this; },
        first() { return stmt.get(...values) ?? null; },
        all() { return { results: stmt.all(...values) }; },
        run() { return { meta: stmt.run(...values) }; },
      };
    },
  } as unknown as D1Database;
}

describe("linked mailbox verification", () => {
  let db: DatabaseSync;
  let env: Env;
  let cookie: string;
  const verify = vi.fn();
  const identities = () => db.prepare("SELECT * FROM external_identities").all();
  const accounts = () => db.prepare("SELECT * FROM mail_accounts").all();

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    for (const file of ["schema.sql", "migrations/002_permissions_mail_system.sql",
      "migrations/003_external_identities_sso.sql", "migrations/015_openai_saml.sql"]) {
      db.exec(readFileSync("db/" + file, "utf8"));
    }
    db.exec(`
      INSERT INTO users (id,email,password_hash,name,created_at,updated_at)
      VALUES ('account','local@example.org','unused','Member','2026','2026');
      INSERT INTO mail_accounts (id,user_id,mail_address,created_at,updated_at)
      VALUES ('mail','account','${email}','2026','2026');
    `);
    env = { DB: d1(db), JWT_SECRET: crypto.randomUUID(), MAIL_SYSTEM_SYNC_SECRET: crypto.randomUUID() };
    const session = await createSession({ env, request: new Request(url), userId: "account" });
    cookie = "chemvault_session=" + session.token;
    verify.mockReset().mockImplementation(async () => Response.json({ code: 200, data: mail }));
    vi.stubGlobal("fetch", verify);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    db.close();
  });

  async function post(overrides: Record<string, unknown> = {}) {
    const request = new Request(url, {
      headers: { cookie, "content-type": "application/json" },
      method: "POST",
      body: JSON.stringify({ verifyAccountId: "mail", mailAddress: email, password: "test-only", ...overrides }),
    });
    return await onRequestPost({ request, env } as never) as Response;
  }

  it("records verification for an existing mailbox without changing the address, settings or permissions", async () => {
    const user = (await getUserById(env.DB, "account"))!;
    const before = accounts();
    expect(await loadSamlMailbox(env.DB, user)).toBeNull();
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(accounts()).toEqual(before);
    expect(identities()).toHaveLength(1);
    expect(await loadSamlMailbox(env.DB, user)).toBe(email);
    await expect(requireSamlIdentity(env, user)).rejects.toMatchObject({ status: 403 });
    expect(db.prepare("SELECT action FROM audit_logs LIMIT 1").get()?.action).toBe("mail_account.verify");
  });

  it("rejects a missing, disabled, ambiguous or different linked mailbox before contacting Mail", async () => {
    expect((await post({ mailAddress: "other@chemvault.science" })).status).toBe(409);
    expect((await post({ verifyAccountId: "old" })).status).toBe(409);
    db.exec("UPDATE mail_accounts SET mail_status = 'disabled'");
    expect((await post()).status).toBe(409);
    db.exec(`INSERT INTO mail_accounts (id,user_id,mail_address,created_at,updated_at)
             VALUES ('other','account','other@chemvault.science','2026','2026')`);
    expect((await post({ verifyAccountId: "other", mailAddress: "other@chemvault.science" })).status).toBe(409);
    db.exec("DELETE FROM mail_accounts");
    expect((await post()).status).toBe(409);
    expect(verify).not.toHaveBeenCalled();
    expect(identities()).toHaveLength(0);
  });

  it("leaves existing identities intact after a password failure or differing Mail principal", async () => {
    db.exec(`INSERT INTO external_identities (id,user_id,provider,provider_user_id,provider_email,created_at,updated_at)
             VALUES ('id','account','chemvault_mail','principal','${email}','2026','2026')`);
    const before = identities();
    verify.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await post()).status).toBe(401);
    for (const override of [{ mailAddress: "else@chemvault.science" }, { mailUserId: "new" },
      { mailUserId: null }, { canLoginMail: false }, { mailStatus: "suspended" }]) {
      verify.mockResolvedValueOnce(Response.json({ code: 200, data: { ...mail, ...override } }));
      expect((await post()).status).toBe(409);
    }
    expect(identities()).toEqual(before);
    expect((await post()).status).toBe(200);
    expect(identities()[0].id).toBe("id");
    expect(await loadSamlMailbox(env.DB, (await getUserById(env.DB, "account"))!)).toBe(email);
  });

  it("never transfers a Mail identity belonging to another account", async () => {
    db.exec(`INSERT INTO users (id,email,password_hash,name,created_at,updated_at)
             VALUES ('other','other@example.org','unused','Other','2026','2026');
             INSERT INTO external_identities (id,user_id,provider,provider_user_id,provider_email,created_at,updated_at)
             VALUES ('id','other','chemvault_mail','principal','${email}','2026','2026')`);
    const before = identities();
    expect((await post()).status).toBe(409);
    expect(identities()).toEqual(before);
  });

  it("retains the original first-time binding flow for users without a mailbox", async () => {
    db.exec("DELETE FROM mail_accounts");
    expect((await post({ verifyAccountId: undefined })).status).toBe(200);
    expect(accounts()[0].mail_address).toBe(email);
    expect(db.prepare("SELECT action FROM audit_logs LIMIT 1").get()?.action).toBe("mail_account.bind");
  });

  it("cannot write a proof if the account changes during verification", async () => {
    verify.mockImplementationOnce(async () => {
      db.exec("UPDATE mail_accounts SET mail_address = 'renamed@chemvault.science'");
      return Response.json({ code: 200, data: mail });
    });
    expect((await post()).status).toBe(409);
    expect(accounts()[0].mail_address).toBe("renamed@chemvault.science");
    expect(identities()).toHaveLength(0);
  });
});
