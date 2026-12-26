import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateManagedUser } from "../functions/_shared/adminUsers";
import { requireUser } from "../functions/_shared/auth";
import { getUserById } from "../functions/_shared/db";
import { runDistributedLifecycleAction } from "../functions/_shared/lifecycle";
import { permanentlyDeleteUser } from "../functions/_shared/userDeletion";
import type { Env, UserRow } from "../functions/_shared/types";
import { onRequestGet as listUsers, onRequestPost as createUser } from "../functions/api/admin/users";
import { onRequestDelete, onRequestGet, onRequestPatch } from "../functions/api/admin/users/[id]";
import { onRequestPatch as patchRole } from "../functions/api/admin/users/[id]/role";
import { onRequestPatch as patchStatus } from "../functions/api/admin/users/[id]/status";
import { createAdminDatabase } from "./helpers/adminDatabase";

vi.mock("../functions/_shared/auth", async (original) => ({
  ...await original<typeof import("../functions/_shared/auth")>(), requireUser: vi.fn(),
}));
vi.mock("../functions/_shared/lifecycle", () => ({ runDistributedLifecycleAction: vi.fn() }));

let db: ReturnType<typeof createAdminDatabase>;
const time = "2026-01-01T00:00:00.000Z";
const actor: UserRow = {
  id: "operator", name: "Operator", email: "operator@example.test", system_role: "admin", role: "free",
  created_at: time, updated_at: time, status: "active", global_status: "active", source: "local",
  avatar_url: null, password_hash: "", institution: null, field_of_interest: null, bio: null, website: null, last_login_at: null,
};

function actAs(user: UserRow) {
  vi.mocked(requireUser).mockResolvedValue({ user, sessionId: "local", tokenHash: "" });
}
beforeEach(() => {
  db = createAdminDatabase();
  vi.clearAllMocks();
  actAs(actor);
  vi.mocked(runDistributedLifecycleAction).mockResolvedValue({
    id: "synthetic_job", action: "delete", status: "failed", results: [{ service: "files", status: "failed" }],
  });
});
afterEach(() => db.close());

function insertUser(id: string, fields: Partial<UserRow> = {}) {
  return db.prepare(`INSERT INTO users (id, email, password_hash, name, role, system_role, status, global_status, created_at, updated_at)
    VALUES (?,?, '', ?,?,?,?,?,?,?)`).bind(
    id, fields.email ?? id + "@example.test", fields.name ?? "Account " + id, fields.role ?? "free", fields.system_role ?? "user",
    fields.status ?? "active", fields.global_status ?? fields.status ?? "active", time, time,
  ).run();
}

async function call(handler: PagesFunction<Env>, method: string, id = "", body?: unknown, search = "") {
  const request = new Request("https://local.test/api/admin/users/" + id + search, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return await handler({ env: { DB: db }, request, params: { id } } as unknown as Parameters<typeof handler>[0]);
}

async function list(search: string) {
  const response = await call(listUsers, "GET", "", undefined, "?" + search);
  expect(response.status).toBe(200);
  return await response.json<{ total: number; page: number; pageSize: number; users: { id: string; mailCount: number }[] }>();
}

describe("admin user directory", () => {
  it("paginates beyond the legacy 200-row limit with stable ordering and an accurate total", async () => {
    for (let i = 0; i < 231; i++) await insertUser(String(i).padStart(3, "0"));
    const legacy = await list("");
    expect(legacy.users).toHaveLength(200);
    expect(legacy.total).toBe(231);
    const ids: string[] = [];
    for (let page = 1; page <= 10; page++) {
      const result = await list(`page=${page}&pageSize=25`);
      expect(result).toMatchObject({ page, pageSize: 25, total: 231 });
      ids.push(...result.users.map((user) => user.id));
    }
    expect(new Set(ids).size).toBe(231);
    expect(ids).toHaveLength(231);
    expect(ids[0]).toBe("230");
    expect(ids.at(-1)).toBe("000");
    expect(await list("pageSize=25&page=11")).toMatchObject({ users: [], total: 231 });
    expect(await list("q=absent")).toMatchObject({ users: [], total: 0 });
  });

  it("searches literal names, primary and linked addresses, and combines role and account filters", async () => {
    await insertUser("one", { name: "Case_One", role: "pro", system_role: "staff", global_status: "disabled" });
    await insertUser("two", { name: "CaseXOne", status: "suspended", global_status: "active" });
    await insertUser("three", { global_status: "deletion_pending" });
    await db.exec("INSERT INTO mail_accounts(id,user_id,mail_address,created_at,updated_at) VALUES ('m','one','alternate@example.test','1','1')");
    for (const query of ["q=CASE_one", "q=one%40example.test", "q=alternate", "role=pro&systemRole=staff&status=disabled"]) {
      expect((await list(query)).users.map((user) => user.id)).toEqual(["one"]);
    }
    expect((await list("status=active")).total).toBe(0);
    expect((await list("status=suspended")).users.map((user) => user.id)).toEqual(["two"]);
    expect((await list("status=deletion_pending")).users.map((user) => user.id)).toEqual(["three"]);
    expect(JSON.stringify(await list(""))).not.toContain("password");
  });

  it("counts mailboxes separately and matches the unassigned overview even with deleted records", async () => {
    await insertUser("a");
    await insertUser("b");
    await insertUser("c");
    await insertUser("d", { status: "deleted" });
    await insertUser("e", { global_status: "deleted" });
    await db.exec(`INSERT INTO mail_accounts(id,user_id,mail_address,mail_status,created_at,updated_at) VALUES
      ('m1','a','first@example.test','active','1','1'),
      ('m2','a','second@example.test','active','1','1'),
      ('m3','b','third@example.test','disabled','1','1'),
      ('m4','c','gone@example.test','deleted','1','1'),
      ('m5','d','deleted@example.test','active','1','1')`);
    const assigned = await list("mail=assigned");
    expect(assigned.total).toBe(2);
    expect(assigned.users.reduce((n, row) => n + row.mailCount, 0)).toBe(3);
    expect(assigned.users[1]).toMatchObject({ id: "a", mailAddress: "second@example.test", mailCount: 2 });
    expect(await list("mail=unassigned")).toMatchObject({ total: 1, users: [{ id: "c", mailAddress: null }] });
    expect(await (await call(onRequestGet, "GET", "a")).json()).toMatchObject({ mailCount: 2, user: { mailCount: 2 } });
    expect(await (await call(onRequestGet, "GET", "d")).json()).toMatchObject({ mailCount: 0, mailAccount: null });
    expect((await list("status=deleted")).users.every((user) => user.mailCount === 0)).toBe(true);
    expect((await list("excludeDeleted=1")).total).toBe(3);
    expect((await list("q=gone")).total).toBe(0);
  });

  it.each(["page=0", "pageSize=201", "page=-1", "pageSize=1.5", "mail=invalid"])("rejects invalid pagination or scope %s", async (query) => {
    expect((await call(listUsers, "GET", "", undefined, "?" + query)).status).toBe(400);
  });
});

describe("explicit user mutations", () => {
  beforeEach(async () => { await insertUser(actor.id, actor); });

  it("creates an optional mailbox atomically and records the resulting identity without returning credentials", async () => {
    const body = {
      name: "New Main", email: "new@example.test", role: "pro", systemRole: "staff", assignMailbox: true,
      mailAccount: { mailAddress: "custom@example.test", displayName: "Custom", mailboxQuotaMb: 500, aliases: ["extra@example.test"] },
    };
    const result = await call(createUser, "POST", "", body);
    expect(result.status).toBe(201);
    const data = await result.json<{ user: { id: string } }>();
    expect(data).toMatchObject({ user: { role: "pro", systemRole: "staff", email: body.email }, mailAccount: body.mailAccount });
    expect(JSON.stringify(data)).not.toContain("password");
    expect((await list("mail=assigned")).users[0].id).toBe(data.user.id);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE target_user_id=?").bind(data.user.id).first("n")).toBe(2);
    expect((await call(createUser, "POST", "", body)).status).toBe(409);
    expect((await list("")).total).toBe(2); // Includes the authenticated operator.
  });

  it("rejects invalid roles, lifecycle states and mailbox drafts before writing", async () => {
    const base = { name: "Draft", email: "draft@example.test" };
    for (const systemRole of ["super_admin", "owner"]) {
      expect((await call(createUser, "POST", "", { ...base, systemRole })).status).toBe(403);
    }
    for (const patch of [
      { status: "deleted" }, { status: "deletion_pending" }, { assignMailbox: true }, { assignMailbox: "false" },
      { assignMailbox: false, mailAccount: { mailAddress: "unexpected@example.test" } },
      { mailAccount: { mailAddress: "x@example.test", aliases: ["bad"] } },
      { mailAccount: { mailAddress: "x@example.test", mailboxQuotaMb: -1 } },
    ]) expect((await call(createUser, "POST", "", { ...base, ...patch })).status).toBe(400);
    expect((await list("")).total).toBe(1); // Includes the authenticated operator.
  });

  it("checks the reviewed identity, role, status and timestamp, and records the change with its previous value", async () => {
    await insertUser("one");
    for (const expected of [
      { expectedUserId: "two" }, { expectedUpdatedAt: "stale" }, { expectedStatus: "disabled" },
      { expectedGlobalStatus: "suspended" }, { expectedSystemRole: "admin" }, { expectedRole: "pro" },
    ]) expect((await call(onRequestPatch, "PATCH", "one", { role: "admin", ...expected })).status).toBe(409);
    expect((await getUserById(db, "one"))?.role).toBe("free");
    const result = await call(onRequestPatch, "PATCH", "one", { role: "pro", expectedUpdatedAt: time });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      user: { id: "one", role: "pro" },
      auditLogs: [{ action: "user.update", details: { result: "success", changes: [{ field: "role", before: "free", after: "pro" }] } }],
    });
    expect((await call(onRequestPatch, "PATCH", "one", { role: "admin", expectedUpdatedAt: time })).status).toBe(409);
    expect((await getUserById(db, "one"))?.role).toBe("pro");
  });

  it("retains legacy role and status responses, forbids lifecycle shortcuts and revokes sessions on disable", async () => {
    await insertUser("one");
    await db.exec("INSERT INTO sessions(id,user_id,token_hash,created_at,expires_at) VALUES ('s','one','','1','2')");
    const role = await call(patchRole, "PATCH", "one", { role: "admin", status: "disabled" });
    expect(await role.json()).toMatchObject({ user: { id: "one", role: "admin", status: "active" } });
    for (const status of ["deleted", "deletion_pending"]) {
      expect((await call(patchStatus, "PATCH", "one", { status })).status).toBe(409);
      expect((await call(onRequestPatch, "PATCH", "one", { globalStatus: status })).status).toBe(409);
    }
    const disable = await call(patchStatus, "PATCH", "one", { status: "disabled" });
    expect(await disable.json()).toMatchObject({ user: { status: "disabled", globalStatus: "disabled" } });
    expect(await db.prepare("SELECT COUNT(*) FROM sessions").first("COUNT(*)")).toBe(0);
  });

  it("blocks self-management, protected-role changes and delegated viewers from writing or reading audit logs", async () => {
    await insertUser("owner", { system_role: "owner" });
    await insertUser("ordinary");
    for (const id of [actor.id, "owner"]) {
      expect((await call(onRequestPatch, "PATCH", id, { role: "admin" })).status).toBe(403);
      expect((await call(onRequestDelete, "DELETE", id)).status).toBe(403);
    }
    expect((await call(onRequestPatch, "PATCH", "ordinary", { systemRole: "super_admin" })).status).toBe(403);
    await db.exec("UPDATE users SET role='admin', system_role='user' WHERE id='operator'");
    actAs({ ...actor, role: "admin", system_role: "user" });
    expect((await call(onRequestPatch, "PATCH", "ordinary", { role: "pro" })).status).toBe(200);
    await db.exec("INSERT INTO user_permissions(id,user_id,permission_key,effect,created_at) VALUES ('v','operator','admin:users:view','allow','1')");
    await db.exec("UPDATE users SET role='free' WHERE id='operator'");
    await db.exec("INSERT INTO mail_accounts(id,user_id,mail_address,aliases,created_at,updated_at) VALUES ('m','ordinary','linked@example.test','[]','1','1')");
    actAs({ ...actor, system_role: "user" });
    const response = await call(onRequestGet, "GET", "ordinary");
    expect(await response.json()).toMatchObject({ canViewAudit: false, auditLogs: [], canViewMail: false, mailAccount: null, mailCount: 1 });
    expect((await list("q=linked")).total).toBe(0);
    expect((await list("q=ordinary")).users[0]).toMatchObject({ mailCount: 1, mailAddress: null, mailStatus: null });
    expect((await call(onRequestPatch, "PATCH", "ordinary", { role: "admin" })).status).toBe(403);
    expect((await call(onRequestDelete, "DELETE", "ordinary")).status).toBe(403);
    expect((await call(createUser, "POST", "", { name: "No", email: "no@example.test" })).status).toBe(403);
    expect(runDistributedLifecycleAction).not.toHaveBeenCalled();
  });

  it("denies creation and every dependent insert after losing administrator authority", async () => {
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      await db.exec("UPDATE users SET system_role='user' WHERE id='operator'");
      return batch(statements);
    });
    const response = await call(createUser, "POST", "", {
      name: "New account", email: "uncreated@example.test", assignMailbox: true,
      mailAccount: { mailAddress: "unassigned@example.test", aliases: [] },
    });
    expect(response.status).toBe(403);
    expect((await list("")).total).toBe(1);
    for (const table of ["mail_accounts", "connected_services", "audit_logs"]) {
      expect(await db.prepare("SELECT COUNT(*) AS n FROM " + table).first("n")).toBe(0);
    }
  });

  it("rechecks a delegated change and retains the target's sessions if a deny is added before commit", async () => {
    await insertUser("one");
    await db.exec(`UPDATE users SET system_role='staff' WHERE id='operator';
      INSERT INTO sessions(id,user_id,token_hash,created_at,expires_at) VALUES ('s','one','','1','2');
      INSERT INTO user_permissions(id,user_id,permission_key,effect,created_at) VALUES
        ('v','operator','admin:users:view','allow','1'),
        ('edit','operator','admin:users:edit','allow','1'),
        ('disable','operator','admin:users:disable','allow','1');`);
    actAs({ ...actor, system_role: "staff" });
    const updated = await call(onRequestPatch, "PATCH", "one", { name: "New name" });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ canViewMail: false, mailAccount: null });
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      await db.exec(`INSERT OR REPLACE INTO role_permissions(id,system_role,permission_key,effect,created_at)
        VALUES ('late-deny','staff','admin:users:disable','deny','2')`);
      return batch(statements);
    });
    expect((await call(onRequestPatch, "PATCH", "one", { status: "disabled" })).status).toBe(409);
    expect((await getUserById(db, "one"))?.status).toBe("active");
    expect(await db.prepare("SELECT COUNT(*) AS n FROM sessions").first("n")).toBe(1);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_logs").first("n")).toBe(1);
  });

  it("leaves sessions intact and skips cleanup if the target changes after the permission check", async () => {
    await insertUser("one");
    const target = (await getUserById(db, "one"))!;
    await db.exec("INSERT INTO sessions(id,user_id,token_hash,created_at,expires_at) VALUES ('s','one','','1','2')");
    await db.exec("UPDATE users SET system_role = 'owner' WHERE id = 'one'");
    await expect(permanentlyDeleteUser({
      env: { DB: db } as Env,
      request: new Request("https://local.test/", { method: "DELETE" }),
      target, action: "admin_delete", actorUserId: actor.id, adminActor: actor,
    })).rejects.toMatchObject({ status: 409 });
    expect(runDistributedLifecycleAction).not.toHaveBeenCalled();
    expect(await db.prepare("SELECT COUNT(*) AS n FROM sessions").first("n")).toBe(1);
    expect((await getUserById(db, "one"))?.status).toBe("active");
  });

  it("does not log or revoke sessions for a stale conditional update", async () => {
    await insertUser("one");
    const target = (await getUserById(db, "one"))!;
    await db.exec("INSERT INTO sessions(id,user_id,token_hash,created_at,expires_at) VALUES ('s','one','','1','2')");
    await db.exec("UPDATE users SET system_role='owner' WHERE id='one'");
    await expect(updateManagedUser({ DB: db } as Env, new Request("https://local.test/"), actor, target,
      { status: "disabled" }, "user")).rejects.toMatchObject({ status: 409 });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_logs").first("n")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM sessions").first("n")).toBe(1);
    expect((await getUserById(db, "one"))?.status).toBe("active");
  });

  it("rolls back user creation and status changes when the audit insert fails", async () => {
    await insertUser("one");
    await db.exec(`CREATE TRIGGER test_block_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'synthetic write failure'); END;`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await call(onRequestPatch, "PATCH", "one", { status: "disabled" })).status).toBe(500);
      expect((await call(createUser, "POST", "", { name: "No commit", email: "rollback@example.test" })).status).toBe(500);
    } finally {
      log.mockRestore();
    }
    expect((await getUserById(db, "one"))?.status).toBe("active");
    expect((await list("")).total).toBe(2); // Includes the authenticated operator.
  });

  it("requires a fresh confirmation for force-local removal after failed cleanup", async () => {
    await insertUser("one");
    const confirmation = { expectedUpdatedAt: time, expectedStatus: "active", expectedGlobalStatus: "active" };
    const pending = await call(onRequestDelete, "DELETE", "one", confirmation);
    expect(pending.status).toBe(202);
    expect(await pending.json()).toMatchObject({ pending: true, forcedLocalDeletion: false });
    expect((await call(onRequestDelete, "DELETE", "one", confirmation)).status).toBe(409);
    expect((await call(patchStatus, "PATCH", "one", { status: "active" })).status).toBe(409);
    expect((await call(patchRole, "PATCH", "one", { role: "pro" })).status).toBe(409);
    expect((await call(onRequestPatch, "PATCH", "one", { status: "active" })).status).toBe(409);
    const current = await getUserById(db, "one");
    expect(current?.global_status).toBe("deletion_pending");
    const removal = await call(onRequestDelete, "DELETE", "one", {
      expectedUpdatedAt: current?.updated_at, expectedStatus: "deletion_pending", expectedGlobalStatus: "deletion_pending",
    });
    expect(await removal.json()).toMatchObject({ ok: true, forcedLocalDeletion: true, pending: false });
    expect(await getUserById(db, "one")).toBeNull();
    expect(runDistributedLifecycleAction).toHaveBeenCalledTimes(2);
  });

  it("handles an older malformed log and a missing target without losing the detail route", async () => {
    await insertUser("one");
    await db.exec("INSERT INTO audit_logs(id,target_user_id,action,details,created_at) VALUES ('old','one','old.event','{broken','1')");
    expect(await (await call(onRequestGet, "GET", "one")).json()).toMatchObject({ auditLogs: [{ details: null }] });
    expect((await call(onRequestGet, "GET", "missing")).status).toBe(404);
  });
});
