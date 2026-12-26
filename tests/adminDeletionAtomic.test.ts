import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, getCookieName } from "../functions/_shared/auth";
import { getUserById } from "../functions/_shared/db";
import { runDistributedLifecycleAction, type LifecycleRun } from "../functions/_shared/lifecycle";
import type { Env } from "../functions/_shared/types";
import { permanentlyDeleteUser } from "../functions/_shared/userDeletion";
import { onRequestDelete as deleteUser } from "../functions/api/admin/users/[id]";
import { onRequestDelete as deleteOwnAccount } from "../functions/api/user/account";
import { createAdminDatabase } from "./helpers/adminDatabase";
import { createAdminWorker } from "./helpers/adminWorker";

vi.mock("../functions/_shared/lifecycle", () => ({ runDistributedLifecycleAction: vi.fn() }));

const base = "https://local.test/api/";
const completed: LifecycleRun = { id: "local", action: "delete", status: "completed", results: [] };
let db: ReturnType<typeof createAdminDatabase>;
let env: Env;
let cookies: Record<string, string>;

beforeEach(async () => {
  vi.mocked(runDistributedLifecycleAction).mockReset().mockResolvedValue(completed);
  db = createAdminDatabase();
  env = { DB: db, JWT_SECRET: crypto.randomUUID() };
  await db.exec(`
    INSERT INTO users(id,email,password_hash,name,system_role,created_at,updated_at) VALUES
      ('operator','operator@example.test','','Operator','admin','1','1'),
      ('subject','subject@example.test','','Subject','user','1','1');
    INSERT INTO mail_accounts(id,user_id,mail_address,created_at,updated_at) VALUES
      ('mail','subject','mail@example.test','1','1');
    INSERT INTO audit_logs(id,actor_user_id,target_user_id,action,created_at) VALUES
      ('history','operator','subject','user.create','1'),
      ('history-actor','subject',NULL,'other','1'),
      ('unrelated','operator',NULL,'other','1');`);
  cookies = {};
  for (const id of ["operator", "subject"]) {
    const session = await createSession({ env, request: new Request(base), userId: id });
    cookies[id] = getCookieName(env) + "=" + session.token;
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

async function remove(self = false) {
  const handler = self ? deleteOwnAccount : deleteUser;
  const request = new Request(base + (self ? "user/account" : "admin/users/subject"), {
    method: "DELETE",
    headers: { cookie: cookies[self ? "subject" : "operator"] },
  });
  return await handler({ env, request, params: { id: "subject" } } as never);
}

async function state() {
  const first = (sql: string) => db.prepare(sql).first<number>("n");
  return {
    subject: (await getUserById(db, "subject"))?.status ?? null,
    sessions: await first("SELECT COUNT(*) n FROM sessions WHERE user_id='subject'"),
    mail: await first("SELECT COUNT(*) n FROM mail_accounts WHERE user_id='subject'"),
    history: await first("SELECT COUNT(*) n FROM audit_logs WHERE id IN ('history','history-actor')"),
    unrelated: await first("SELECT COUNT(*) n FROM audit_logs WHERE id = 'unrelated'"),
    events: (await db.prepare("SELECT action FROM audit_logs WHERE action LIKE 'user.delete.%'").all<{ action: string }>())
      .results.map((event) => event.action),
  };
}
const initial = { subject: "active", sessions: 1, mail: 1, history: 2, unrelated: 1, events: [] };
const pending = { ...initial, subject: "deletion_pending", sessions: 0, events: ["user.delete.pending"] };

describe("deletion admission, lifecycle and final cleanup", () => {
  it("leaves sessions and audit history untouched when the actor is revoked before the initial write", async () => {
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      await db.exec("UPDATE users SET system_role='user' WHERE id='operator'");
      return batch(statements);
    });
    expect((await remove()).status).toBe(409);
    expect(runDistributedLifecycleAction).not.toHaveBeenCalled();
    expect(await state()).toEqual(initial);
  });

  it.each([
    ["actor loses the role", "UPDATE users SET system_role='user' WHERE id='operator'"],
    ["actor is blocked", "UPDATE users SET global_status='disabled' WHERE id='operator'"],
    ["target is promoted", "UPDATE users SET system_role='owner' WHERE id='subject'"],
    ["target receives a new revision", "UPDATE users SET updated_at='newer' WHERE id='subject'"],
    ["target changes email", "UPDATE users SET email='new@example.test' WHERE id='subject'"],
  ])("keeps history and local data if the %s while the service runs", async (_name, change) => {
    vi.mocked(runDistributedLifecycleAction).mockImplementationOnce(async () => {
      await db.exec(change);
      return completed;
    });
    expect((await remove()).status).toBe(409);
    expect(await state()).toEqual(pending);
  });

  it("honors a delegated delete grant only while it remains in effect", async () => {
    await db.exec(`UPDATE users SET system_role='user' WHERE id='operator';
      INSERT INTO user_permissions(id,user_id,permission_key,effect,created_at) VALUES
      ('view','operator','admin:users:view','allow','1'),('remove','operator','admin:users:delete','allow','1')`);
    vi.mocked(runDistributedLifecycleAction).mockImplementationOnce(async () => {
      await db.exec("DELETE FROM user_permissions WHERE id='remove'");
      return completed;
    });
    expect((await remove()).status).toBe(409);
    expect(await state()).toEqual(pending);
  });

  it.each([
    ["starting the audit", "BEFORE INSERT ON audit_logs WHEN NEW.action='user.delete.pending'", initial],
    ["recording success", "BEFORE INSERT ON audit_logs WHEN NEW.action='user.delete.admin'", pending],
    ["purging history", "BEFORE DELETE ON audit_logs", pending],
    ["deleting the subject", "BEFORE DELETE ON users", pending],
  ] as const)("rolls back the transaction if %s fails", async (_name, trigger, expected) => {
    await db.exec(`CREATE TRIGGER test_failure ${trigger} BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await remove()).status).toBe(500);
    expect(runDistributedLifecycleAction).toHaveBeenCalledTimes(expected === initial ? 0 : 1);
    expect(await state()).toEqual(expected);
  });

  it("records the pending state if dispatch itself fails", async () => {
    vi.mocked(runDistributedLifecycleAction).mockRejectedValueOnce(new Error("synthetic failure"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await remove()).status).toBe(500);
    expect(await state()).toEqual(pending);
  });

  it.each([false, true])("clears just the subject and keeps the final result (self = %s)", async (self) => {
    const response = await remove(self);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, pending: false });
    expect(await state()).toEqual({
      subject: null, sessions: 0, mail: 0, history: 0, unrelated: 1,
      events: [self ? "user.delete.self" : "user.delete.admin"],
    });
    expect((await getUserById(db, "operator"))?.status).toBe("active");
  });

  it("permits internal reconciliation only for the originally pending subject", async () => {
    const retry = async () => permanentlyDeleteUser({
      env, request: new Request(base), action: "admin_delete", actorUserId: null, target: (await getUserById(db, "subject"))!,
    });
    await expect(retry()).rejects.toMatchObject({ status: 409 });
    expect(await state()).toEqual(initial);
    await db.exec("UPDATE users SET status='deletion_pending',global_status='deletion_pending' WHERE id='subject'");
    expect((await retry()).lifecycleJob.status).toBe("completed");
    expect((await state()).subject).toBeNull();
  });
});

// The Pages bundle runs its own real handlers, with no external service URLs.
it("requires a fresh review between pending deletion, a retry and forced removal on local D1", async () => {
  const worker = await createAdminWorker();
  try {
    const database = worker.db;
    await database.prepare(`INSERT INTO users(id,email,password_hash,name,system_role,created_at,updated_at) VALUES
      ('operator','operator@example.test','','Operator','admin','1','1'),
      ('subject','subject@example.test','','Subject','user','1','1')`).run();
    const call = await worker.asUser("operator");
    await worker.asUser("subject");
    const path = "/api/admin/users/subject";
    const reviewed = async () => {
      const user = (await getUserById(database, "subject"))!;
      return { expectedUpdatedAt: user.updated_at, expectedStatus: user.status, expectedUserId: user.id };
    };
    const initial = await reviewed();
    const response = await call(path, { method: "DELETE", body: initial });
    expect(response.status).toBe(202);
    const { lifecycleJobId } = await response.json() as { lifecycleJobId: string };
    expect(await database.prepare("SELECT id FROM sessions WHERE user_id = 'subject'").first()).toBeNull();
    expect((await call(path, { method: "DELETE", body: initial })).status).toBe(409);
    const pending = await reviewed();
    expect(pending.expectedStatus).toBe("deletion_pending");
    const retry = await call("/api/admin/lifecycle/" + lifecycleJobId, { method: "POST", body: pending });
    expect(retry.status).toBe(202);
    expect((await call(path, { method: "DELETE", body: pending })).status).toBe(409);
    expect(await database.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='user.delete.pending'").first("n")).toBe(2);
    const removed = await call(path, { method: "DELETE", body: await reviewed() });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ ok: true, pending: false, forcedLocalDeletion: true, lifecycleStatus: "failed" });
    expect(await getUserById(database, "subject")).toBeNull();
    const events = await database.prepare("SELECT action FROM audit_logs WHERE target_user_id='subject'").all();
    expect(events.results).toEqual([{ action: "user.delete.admin.force_local" }]);
  } finally {
    await worker.dispose();
  }
}, 45_000);
