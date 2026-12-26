import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../functions/_shared/auth";
import type { Env, PublicMailAccount } from "../functions/_shared/types";
import { onRequestGet as listMail, onRequestPost as createMail } from "../functions/api/admin/mail/accounts";
import {
  onRequestGet as getMail,
  onRequestPatch as patchMail,
  onRequestDelete as deleteMail,
} from "../functions/api/admin/mail/accounts/[id]";
import { onRequestGet as latestImport, onRequestPost as importMail } from "../functions/api/admin/mail-sync/manual";
import { createAdminDatabase } from "./helpers/adminDatabase";

let db: ReturnType<typeof createAdminDatabase>;
let env: Env;
let cookie: string;
const date = "2026-01-01T00:00:00.000Z";
const base = "https://test.invalid/api/admin/";
const create = { userId: "main", mailAddress: "local@example.test", aliases: ["a@example.test"] };

beforeEach(async () => {
  db = createAdminDatabase();
  env = { DB: db, JWT_SECRET: crypto.randomUUID() };
  for (const [id, role] of [["actor", "admin"], ["main", "user"], ["other", "user"], ["protected", "owner"]]) {
    await db.prepare(`INSERT INTO users (id, email, name, system_role, password_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, '', ?, ?)`).bind(id, id + "@example.test", id, role, date, date).run();
  }
  const session = await createSession({ env, request: new Request(base), userId: "actor" });
  cookie = "chemvault_session=" + session.token;
});
afterEach(() => db.close());

async function call(handler: PagesFunction<Env>, method = "GET", body?: unknown, id = "", query = "") {
  const path = handler === latestImport || handler === importMail ? "mail-sync/manual" : "mail/accounts";
  const request = new Request(base + path + (id ? "/" + id : "") + query, {
    method,
    headers: { cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handler({ env, request, params: { id } } as unknown as Parameters<PagesFunction<Env>>[0]);
}

async function assign(input = create) {
  const response = await call(createMail, "POST", input);
  expect(response.status).toBe(201);
  return (await response.json<{ account: PublicMailAccount }>()).account;
}

async function count(table: string) {
  return db.prepare("SELECT count(*) AS count FROM " + table).first<number>("count");
}

describe("Admin mailbox handlers", () => {
  it.each(["assign", "update", "delete", "import"] as const)("refuses a stale %s after the operator is demoted", async (action) => {
    const original = action === "update" || action === "delete" ? await assign() : null;
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      await db.exec("UPDATE users SET system_role='user' WHERE id='actor'");
      return batch(statements);
    });
    const response = action === "import" ? await call(importMail, "POST", { adminUsers: [{ email: "team@example.test" }] })
      : action === "assign" ? await call(createMail, "POST", create)
      : action === "update" ? await call(patchMail, "PATCH", { mailboxQuotaMb: 9000 }, original!.id)
      : await call(deleteMail, "DELETE", undefined, original!.id);
    expect(response.status).toBe(409);
    expect(await count("mail_accounts")).toBe(original ? 1 : 0);
    expect(await count("audit_logs")).toBe(original ? 1 : 0);
    expect(await count("mail_admin_sync")).toBe(0);
    expect(await count("admin_sync_logs")).toBe(0);
    if (original) {
      const saved = await db.prepare("SELECT mail_status, mailbox_quota_mb FROM mail_accounts WHERE id=?").bind(original.id).first();
      expect(saved).toMatchObject({ mail_status: original.mailStatus, mailbox_quota_mb: original.mailboxQuotaMb });
    }
  });

  it("keeps the main account and untouched fields, rejects stale writes and soft deletes only the selected row", async () => {
    const first = await assign();
    const second = await assign({ ...create, mailAddress: "second@example.test", aliases: [] });
    const guard = { expectedUpdatedAt: first.updatedAt, userId: first.userId };
    const patch = await call(patchMail, "PATCH", { ...guard, mailboxQuotaMb: 0 }, first.id);
    expect(patch.status).toBe(200);
    const { account } = await (await call(getMail, "GET", undefined, first.id)).json<{ account: PublicMailAccount }>();
    expect(account).toMatchObject({ ...create, mailboxQuotaMb: 0, mailStatus: "active", mailRole: "mailbox_user" });
    expect(account.updatedAt).not.toBe(first.updatedAt);
    expect((await call(patchMail, "PATCH", { ...guard, mailboxQuotaMb: 72 }, first.id)).status).toBe(409);
    expect((await call(deleteMail, "DELETE", guard, first.id)).status).toBe(409);
    expect((await call(deleteMail, "DELETE", { expectedUpdatedAt: account.updatedAt, userId: "main" }, first.id)).status).toBe(200);
    expect((await call(getMail, "GET", undefined, first.id)).status).toBe(404);
    expect(await (await call(listMail)).json()).toMatchObject({ total: 1, accounts: [{ id: second.id, mailboxCount: 1 }] });
    expect(await db.prepare("SELECT status FROM users WHERE id = 'main'").first("status")).toBe("active");
    expect(await count("audit_logs")).toBe(4);
    const details = await db.prepare("SELECT details FROM audit_logs WHERE action = 'mail_account.update'").first<string>("details");
    expect(JSON.parse(details!)).toMatchObject({ changes: [{ field: "mailboxQuotaMb", before: 1024, after: 0 }], result: "success" });
  });

  it("requires a current target and rejects protected, pending, duplicated or invalid changes before writing", async () => {
    for (const [payload, status] of [
      [{ ...create, userId: "protected" }, 403],
      [{ ...create, expectedUserUpdatedAt: "stale" }, 409],
      [{ ...create, aliases: ["bad"] }, 400],
      [{ ...create, mailStatus: "deleted" }, 400],
      [{ ...create, mailboxQuotaMb: "" }, 400],
      [{ ...create, mailRole: "mailbox_super" }, 400],
    ] as const) expect((await call(createMail, "POST", payload)).status).toBe(status);

    const mailbox = await assign();
    expect((await call(createMail, "POST", create)).status).toBe(409);
    for (const [payload, status] of [
      [{ mailStatus: "deleted" }, 400], [{ canReceive: true }, 400], [{ aliases: ["bad"] }, 400],
      [{ mailboxQuotaMb: null }, 400], [{ userId: "other", mailboxQuotaMb: 80 }, 409],
    ] as const) expect((await call(patchMail, "PATCH", payload, mailbox.id)).status).toBe(status);
    await db.prepare("UPDATE users SET global_status = 'deletion_pending' WHERE id='main'").run();
    expect((await call(patchMail, "PATCH", { mailStatus: "disabled" }, mailbox.id)).status).toBe(409);
    expect((await call(deleteMail, "DELETE", undefined, mailbox.id)).status).toBe(409);
    expect(await count("audit_logs")).toBe(1);
  });

  it("keeps malformed legacy aliases intact and available for repair without blocking other changes", async () => {
    const { id } = await assign();
    for (const raw of ["malformed", "null", "[{}]"]) {
      await db.prepare("UPDATE mail_accounts SET aliases=? WHERE id=?").bind(raw, id).run();
      expect(await (await call(listMail)).json()).toMatchObject({ accounts: [{ id, aliases: [], aliasesUnreadable: true }] });
      for (const payload of [{ aliases: [] }, { mailAddress: "edited@example.test" }]) {
        expect((await call(patchMail, "PATCH", payload, id)).status).toBe(400);
      }
    }
    const updated = await call(patchMail, "PATCH", { mailboxQuotaMb: 512 }, id);
    expect(await updated.json()).toMatchObject({ account: { id, aliasesUnreadable: true, mailboxQuotaMb: 512 } });
    expect(await db.prepare("SELECT aliases FROM mail_accounts WHERE id=?").bind(id).first("aliases")).toBe("[{}]");
    expect(await count("audit_logs")).toBe(2);
  });

  it("paginates deterministically and reports all linked mailboxes despite a search filter", async () => {
    await assign();
    await assign({ ...create, mailAddress: "second@example.test", aliases: [] });
    await assign({ userId: "other", mailAddress: "retired@example.test", aliases: [] });
    await db.prepare("UPDATE users SET global_status = 'deleted' WHERE id='other'").run();
    const filter = (query: string) => call(listMail, "GET", undefined, "", query)
      .then((res) => res.json<{ accounts: Array<PublicMailAccount & { mailboxCount: number }>; total: number }>());
    const a = await filter("?limit=1&offset=0");
    const b = await filter("?limit=1&offset=1");
    expect(a.total).toBe(2);
    expect(a.accounts).toHaveLength(1);
    expect(b.accounts[0].id).not.toBe(a.accounts[0].id);
    expect(await filter("?q=second")).toMatchObject({ total: 1, accounts: [{ mailboxCount: 2 }] });
    expect(await filter("?q=%25")).toMatchObject({ total: 0, accounts: [] });
    expect((await filter("?userId=main")).accounts).toHaveLength(2);
    expect(await filter("?userId=other")).toMatchObject({ total: 0, accounts: [] });
  });

  it("returns the selected owner without mail, and rejects a second assignment based on a stale count", async () => {
    const get = async () => (await call(listMail, "GET", undefined, "", "?userId=main")).json();
    expect(await get()).toMatchObject({ mainAccount: { id: "main", email: "main@example.test", mailCount: 0 } });
    const attempts = await Promise.all(["one", "two"].map((prefix) => call(createMail, "POST", {
      userId: "main", expectedMailboxCount: 0, expectedUserUpdatedAt: date, mailAddress: prefix + "@example.test",
    })));
    expect(attempts.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(await get()).toMatchObject({ mainAccount: { id: "main", mailCount: 1 }, total: 1 });
    expect(await count("audit_logs")).toBe(1);
  });

  it("commits just one of two simultaneous changes to the same revision", async () => {
    const item = await assign();
    const results = await Promise.all([512, 2048].map((amount) => call(patchMail, "PATCH", {
      mailboxQuotaMb: amount, expectedUpdatedAt: item.updatedAt,
    }, item.id)));
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await count("audit_logs")).toBe(2);
  });

  it("keeps old partial PATCH and DELETE clients and prevents edits by delegated read-only actors", async () => {
    const first = await assign();
    expect((await call(patchMail, "PATCH", { mailStatus: "disabled" }, first.id)).status).toBe(200);
    const second = await assign({ ...create, mailAddress: "another@example.test", aliases: [] });
    expect((await call(deleteMail, "DELETE", undefined, second.id)).status).toBe(200);
    await db.prepare("UPDATE users SET system_role='user' WHERE id='actor'").run();
    await db.prepare(`INSERT INTO user_permissions (id, user_id, permission_key, effect, created_at)
      VALUES ('view-users', 'actor', 'admin:users:view', 'allow', ?), ('view-mail', 'actor', 'admin:mail:view', 'allow', ?)`)
      .bind(date, date).run();
    expect((await call(listMail)).status).toBe(200);
    expect((await call(patchMail, "PATCH", { mailStatus: "active" }, first.id)).status).toBe(403);
    expect((await call(deleteMail, "DELETE", undefined, first.id)).status).toBe(403);
    expect((await call(importMail, "POST", { superUsers: [{ email: create.mailAddress }] })).status).toBe(403);
    expect(await count("audit_logs")).toBe(4);
  });
});

describe("Manual Mail references", () => {
  const item = { email: "team@example.test", name: "Team" };
  const payload = { adminUsers: [item], superUsers: [{ email: "other@example.test" }] };
  async function latest() {
    const result = await call(latestImport);
    expect(result.status).toBe(200);
    return (await result.json<{ lastRun: { id: string } | null }>()).lastRun;
  }

  it("loads a read-only empty status and rejects malformed or conflicting rows without touching any table", async () => {
    expect(await latest()).toBeNull();
    for (const invalid of [
      {}, { adminUsers: {} }, { adminUsers: [null] }, { adminUsers: [item, { email: "no" }] },
      { adminUsers: [item, item] }, { adminUsers: [item], superUsers: [{ email: item.email.toUpperCase() }] },
    ]) expect((await call(importMail, "POST", invalid)).status).toBe(400);
    for (const table of ["mail_admin_sync", "admin_sync_logs", "audit_logs", "mail_accounts"]) expect(await count(table)).toBe(0);
  });

  it("keeps one role per address, detects a stale preview, and records actual outcomes without granting authority", async () => {
    const post = (data: unknown) => call(importMail, "POST", data);
    expect(await (await post({ ...payload, expectedLastRunId: null })).json())
      .toMatchObject({ created: 2, updated: 0, skipped: 0 });
    const previous = await latest();
    expect(previous).toMatchObject({ source: "mail_system_manual", created: 2, updated: 0, skipped: 0 });
    expect((await post({ ...payload, expectedLastRunId: null })).status).toBe(409);
    expect(await (await post({ ...payload, expectedLastRunId: previous?.id })).json())
      .toMatchObject({ created: 0, updated: 0, skipped: 2 });
    expect(await (await post({ superUsers: [item] })).json()).toMatchObject({ created: 0, updated: 1, skipped: 0 });
    expect(await db.prepare("SELECT mail_role FROM mail_admin_sync WHERE email = ?").bind(item.email).first("mail_role")).toBe("super");
    expect(await count("mail_admin_sync")).toBe(2);
    expect(await count("admin_sync_logs")).toBe(3);
    expect(await count("audit_logs")).toBe(3);
    expect(await count("mail_accounts")).toBe(0);
    expect(await db.prepare("SELECT system_role FROM users WHERE id='other'").first("system_role")).toBe("user");
  });

  it("reports unknown legacy counters safely and refuses ambiguous stored roles without partial imports", async () => {
    await db.prepare(`INSERT INTO admin_sync_logs (id, source, action, details, created_at)
      VALUES ('legacy','mail_system_manual','manual_sync','bad json',?)`).bind(date).run();
    expect(await latest()).toMatchObject({ id: "legacy", created: null, updated: null, skipped: null });
    await db.prepare(`INSERT INTO mail_admin_sync (id,email,mail_role,synced_at)
      VALUES ('a', ?, 'admin', ?), ('b', ?, 'super', ?)`).bind(item.email, date, item.email, date).run();
    expect((await call(importMail, "POST", payload)).status).toBe(409);
    expect(await count("mail_admin_sync")).toBe(2);
    expect(await count("admin_sync_logs")).toBe(1);
    expect(await count("audit_logs")).toBe(0);
  });
});
