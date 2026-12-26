import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, getCookieName } from "../functions/_shared/auth";
import { getUserById } from "../functions/_shared/db";
import { runDistributedLifecycleAction } from "../functions/_shared/lifecycle";
import type { Env } from "../functions/_shared/types";
import { onRequestGet, onRequestPost } from "../functions/api/admin/lifecycle/[id]";
import { createAdminDatabase } from "./helpers/adminDatabase";

vi.mock("../functions/_shared/lifecycle", () => ({ runDistributedLifecycleAction: vi.fn() }));

let db: ReturnType<typeof createAdminDatabase>;
let env: Env;
let cookie: string;
const local = "https://local.test/api/admin/lifecycle/";

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(runDistributedLifecycleAction).mockResolvedValue({
    id: "retry", action: "delete", status: "failed", results: [{ service: "mail", status: "failed" }],
  });
  db = createAdminDatabase();
  env = { DB: db, JWT_SECRET: crypto.randomUUID() } as Env;
  await db.exec(`
    INSERT INTO users(id,email,password_hash,name,system_role,status,global_status,created_at,updated_at) VALUES
      ('admin','admin@example.test','','Admin','admin','active','active','1','1'),
      ('subject','subject@example.test','','Subject','user','deletion_pending','deletion_pending','1','1');
    INSERT INTO lifecycle_jobs(id,action,subject_user_id,status,created_at,updated_at,service_results_json)
      VALUES ('failed','delete','subject','failed','1','1',
      '[null,{"service":"mail","status":"failed","httpStatus":503,"error":"synthetic-private-value","data":"omit"}]');
  `);
  const session = await createSession({ env, request: new Request(local), userId: "admin" });
  cookie = getCookieName(env) + "=" + session.token;
});
afterEach(() => db.close());

async function call(id = "failed", payload?: unknown, method = "POST") {
  const request = new Request(local + id, {
    method, headers: { cookie }, body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const handler = method === "GET" ? onRequestGet : onRequestPost;
  return await handler({ request, env, params: { id } } as unknown as Parameters<typeof handler>[0]);
}

describe("retrying failed deletion cleanup", () => {
  it("does not expose remote error text or malformed service entries", async () => {
    const result = await call("failed", undefined, "GET");
    const data = await result.json();
    expect(data).toMatchObject({ job: { services: [{ service: "mail", status: "failed", httpStatus: 503 }] } });
    expect(JSON.stringify(data)).not.toContain("synthetic-private-value");
    expect(JSON.stringify(data)).not.toContain("omit");
  });

  it("does not let delegated viewers or ordinary administrators retry protected accounts", async () => {
    await db.exec("UPDATE users SET system_role='super_admin' WHERE id='subject'");
    expect((await call()).status).toBe(403);
    await db.exec("UPDATE users SET system_role='owner' WHERE id='subject'");
    expect((await call()).status).toBe(403);
    await db.exec(`UPDATE users SET system_role='user';
      INSERT INTO user_permissions(id,user_id,permission_key,effect,created_at)
        VALUES ('view','admin','admin:users:view','allow','1')`);
    expect((await call()).status).toBe(403);
    expect(runDistributedLifecycleAction).not.toHaveBeenCalled();
  });

  it("checks identity, reviewed version, pending status, and the latest deletion job before cleanup", async () => {
    expect((await call("absent")).status).toBe(404);
    expect((await call("failed", { expectedUserId: "other" })).status).toBe(409);
    expect((await call("failed", { expectedUpdatedAt: "old" })).status).toBe(409);
    await db.exec("UPDATE users SET status='active',global_status='active' WHERE id='subject'");
    expect((await call()).status).toBe(409);
    await db.exec(`UPDATE users SET status='deletion_pending',global_status='deletion_pending' WHERE id='subject';
      INSERT INTO lifecycle_jobs(id,action,subject_user_id,status,created_at,updated_at)
        VALUES ('latest','delete','subject','running','1','1')`);
    expect((await call()).status).toBe(409);
    expect((await call("latest")).status).toBe(409);
    await db.exec("UPDATE lifecycle_jobs SET status='failed' WHERE id='latest'");
    expect((await call()).status).toBe(409);
    expect(runDistributedLifecycleAction).not.toHaveBeenCalled();
    expect((await getUserById(db, "subject"))?.updated_at).toBe("1");
  });

  it("keeps a failed retry pending even if a caller requests forced local deletion", async () => {
    const result = await call("failed", { expectedUserId: "subject", expectedUpdatedAt: "1", forceLocal: true });
    expect(result.status).toBe(202);
    expect(await result.json()).toMatchObject({ ok: false, retriedFrom: "failed", lifecycleStatus: "failed" });
    expect((await getUserById(db, "subject"))?.status).toBe("deletion_pending");
    expect(await db.prepare("SELECT action FROM audit_logs WHERE target_user_id='subject'").first("action")).toBe("user.delete.pending");
    expect(runDistributedLifecycleAction).toHaveBeenCalledTimes(1);
  });

  it("accepts the legacy empty request and removes the account only after service confirmation", async () => {
    vi.mocked(runDistributedLifecycleAction).mockResolvedValueOnce({
      id: "retry", action: "delete", status: "completed", results: [{ service: "mail", status: "completed" }],
    });
    const result = await call();
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ ok: true, retriedFrom: "failed", lifecycleStatus: "completed" });
    expect(await getUserById(db, "subject")).toBeNull();
  });
});
