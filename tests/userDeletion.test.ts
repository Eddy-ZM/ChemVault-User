import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUserById } from "../functions/_shared/db";
import { runDistributedLifecycleAction } from "../functions/_shared/lifecycle";
import { permanentlyDeleteUser } from "../functions/_shared/userDeletion";
import type { Env } from "../functions/_shared/types";
import { createAdminDatabase } from "./helpers/adminDatabase";

vi.mock("../functions/_shared/lifecycle", () => ({ runDistributedLifecycleAction: vi.fn() }));

let db: ReturnType<typeof createAdminDatabase>;

async function start(forceLocal = false) {
  const adminActor = (await getUserById(db, "admin_user"))!;
  const target = (await getUserById(db, "user_test"))!;
  return permanentlyDeleteUser({
    env: { DB: db } as Env,
    request: new Request("https://local.test/api/admin/users/user_test", { method: "DELETE" }),
    target,
    actorUserId: adminActor.id,
    adminActor,
    action: "admin_delete",
    forceLocal,
  });
}

async function audit() {
  const row = await db.prepare("SELECT action, details FROM audit_logs WHERE target_user_id = 'user_test'")
    .first<{ action: string; details: string }>();
  return row && { action: row.action, details: JSON.parse(row.details) };
}

describe("permanentlyDeleteUser", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    db = createAdminDatabase();
    await db.exec(`INSERT INTO users(id,email,password_hash,name,role,system_role,status,global_status,created_at,updated_at) VALUES
      ('admin_user','admin@example.test','','Operator','free','admin','active','active','1','1'),
      ('user_test','target@example.test','','Subject','admin','admin','deletion_pending','deletion_pending','1','1')`);
    vi.mocked(runDistributedLifecycleAction).mockResolvedValue({
      id: "job_failed",
      action: "delete",
      status: "failed",
      results: [{ service: "files", status: "failed", error: "Synthetic private service output." }],
    });
  });

  afterEach(() => db.close());

  it("keeps the local user pending when lifecycle deletion fails without force", async () => {
    const result = await start();

    expect(result.lifecycleJob.status).toBe("failed");
    expect(result.forcedLocalDeletion).toBe(false);
    expect(await getUserById(db, "user_test")).toMatchObject({ status: "deletion_pending", global_status: "deletion_pending" });
    expect(await audit()).toEqual({
      action: "user.delete.pending",
      details: { result: "pending", lifecycleJobId: "job_failed", services: [{ service: "files", status: "failed" }] },
    });
  });

  it("removes a deletion-pending local user when admin force local deletion is requested", async () => {
    const result = await start(true);

    expect(result.lifecycleJob.status).toBe("failed");
    expect(result.forcedLocalDeletion).toBe(true);
    expect(await getUserById(db, "user_test")).toBeNull();
    expect(await audit()).toEqual({
      action: "user.delete.admin.force_local",
      details: {
        result: "success", deletionMode: "local_hard_delete_after_lifecycle_failure",
        lifecycleJobId: "job_failed", services: [{ service: "files", status: "failed" }],
      },
    });
  });
});
