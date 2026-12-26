import { adminWriteGuard } from "./adminWriteGuard";
import { makeAuditDetails } from "./permissions";
import { randomId } from "./security";
import { runDistributedLifecycleAction, type LifecycleRun } from "./lifecycle";
import { ApiError } from "./responses";
import type { Env, UserRow } from "./types";

export interface DeletedUserRecord {
  id: string;
  email: string;
  name: string;
  role: string;
  systemRole: string;
  source: string;
  status: string;
  globalStatus: string;
}

export function buildDeletedUserRecord(user: UserRow): DeletedUserRecord {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    systemRole: user.system_role,
    source: user.source,
    status: user.status,
    globalStatus: user.global_status,
  };
}

export interface DeleteUserResult {
  deletedUser: DeletedUserRecord;
  lifecycleJob: LifecycleRun;
  forcedLocalDeletion: boolean;
}

// Service errors may contain upstream account data. Administrative views only
// need the service, its outcome and the optional HTTP status.
export function publicLifecycleServices(value: string) {
  let source: unknown;
  try { source = JSON.parse(value); } catch { return []; }
  if (!Array.isArray(source)) return [];
  return source.flatMap((item) => {
    if (!item || typeof item.service !== "string" || !/^[a-z][a-z0-9_-]{0,48}$/i.test(item.service)
      || !["completed", "failed"].includes(item.status)) return [];
    return [{
      service: item.service, status: item.status,
      httpStatus: Number.isInteger(item.httpStatus) && item.httpStatus >= 100 && item.httpStatus <= 599 ? item.httpStatus : undefined,
      error: item.status === "failed" && item.error ? "The service did not confirm completion." : undefined,
    }];
  });
}

type DeletionActor = Pick<UserRow, "id" | "role" | "system_role">;
type DeletionInput = {
  env: Env;
  request: Request;
  target: UserRow;
} & (
  | { action: "admin_delete"; actorUserId: string; adminActor: DeletionActor; forceLocal?: boolean; retryJobId?: string }
  | { action: "admin_delete"; actorUserId: null; adminActor?: never; forceLocal?: never; retryJobId?: never }
  | { action: "self_delete"; actorUserId: string; adminActor?: never; forceLocal?: never; retryJobId?: never }
);

function deletionConflict() {
  return new ApiError("VALIDATION_ERROR", "This account or your access changed. Reload the account before continuing.", 409);
}

export async function permanentlyDeleteUser(input: DeletionInput): Promise<DeleteUserResult> {
  const { target, env, request, actorUserId, adminActor } = input;
  const db = env.DB;
  const pending = target.status === "deletion_pending" || target.global_status === "deletion_pending";
  if (input.action === "self_delete") {
    if (actorUserId !== target.id) throw deletionConflict();
  } else if (adminActor) {
    if (actorUserId !== adminActor.id || actorUserId === target.id) throw deletionConflict();
  } else if (actorUserId !== null || !pending) {
    // The internal reconciler has no interactive actor and only resumes pending cleanup.
    throw deletionConflict();
  }
  const actor = adminActor ? adminWriteGuard(adminActor, ["admin:users:delete"]) : { sql: "1", values: [] };
  const subject = `id = ? AND email = ? AND updated_at = ? AND role = ? AND COALESCE(system_role, 'user') = ?
    AND status = ? AND COALESCE(global_status, status, 'active') = ?`;
  const previous = Date.parse(target.updated_at);
  const now = new Date(Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0)).toISOString();
  const version = [target.id, target.email, target.updated_at, target.role, target.system_role, target.status, target.global_status];
  const retry = input.retryJobId ? `AND (SELECT CASE WHEN status = 'failed' THEN id END
    FROM lifecycle_jobs WHERE subject_user_id = users.id AND action = 'delete'
    ORDER BY created_at DESC, rowid DESC LIMIT 1) = ?` : "";

  const auditInsert = `INSERT INTO audit_logs
    (id, actor_user_id, target_user_id, action, resource_type, resource_id, details, ip, user_agent, created_at)
    SELECT ?, ?, ?, ?, 'user', ?, ?, ?, ?, ? WHERE `;
  const auditValues = (id: string, action: string, details: Record<string, unknown>) => [
    id, actorUserId, target.id, action, target.id, makeAuditDetails(details),
    request.headers.get("cf-connecting-ip"), request.headers.get("user-agent"), new Date().toISOString(),
  ];

  // Record the transition before contacting services. If dispatch or final local
  // cleanup fails, the account and its earlier audit history remain available.
  const pendingId = randomId("audit");
  const [, started] = await db.batch([
    db.prepare(`UPDATE users SET status = 'deletion_pending', global_status = 'deletion_pending', updated_at = ?
      WHERE ${subject} AND ${actor.sql} ${retry}`)
      .bind(now, ...version, ...actor.values, ...(input.retryJobId ? [input.retryJobId] : [])),
    db.prepare(auditInsert + "changes() = 1")
      .bind(...auditValues(pendingId, "user.delete.pending", { result: "pending" })),
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND changes() = 1").bind(target.id),
  ]);
  if (started.meta.changes !== 1) throw deletionConflict();

  const lifecycleJob = await runDistributedLifecycleAction({ env, target, actorUserId, action: "delete" });
  const forcedLocalDeletion = Boolean(adminActor && pending && !input.retryJobId
    && input.forceLocal && lifecycleJob.status !== "completed");
  const completed = lifecycleJob.status === "completed" || forcedLocalDeletion;
  const outcome = {
    lifecycleJobId: lifecycleJob.id,
    services: lifecycleJob.results.map(({ service, status }) => ({ service, status })),
  };

  // A service call can outlive the original confirmation. The version written by
  // this attempt, its pending state and the actor's current authority must still match.
  const current = `EXISTS (SELECT 1 FROM users WHERE ${subject}) AND ${actor.sql}`;
  const expected = [target.id, target.email, now, target.role, target.system_role,
    "deletion_pending", "deletion_pending", ...actor.values];
  if (!completed) {
    const result = await db.prepare(`UPDATE audit_logs SET details = ? WHERE id = ? AND ${current}`)
      .bind(makeAuditDetails({ ...outcome, result: "pending" }), pendingId, ...expected).run();
    if (result.meta.changes !== 1) throw deletionConflict();
  } else {
    const auditId = randomId("audit");
    const action = forcedLocalDeletion ? "user.delete.admin.force_local"
      : input.action === "self_delete" ? "user.delete.self" : "user.delete.admin";
    const details = {
      ...outcome, result: "success",
      deletionMode: forcedLocalDeletion ? "local_hard_delete_after_lifecycle_failure" : "distributed_hard_delete",
    };
    // This unique event admits the entire batch. A stale review cannot purge
    // data, and a failing DELETE rolls back the event and every other statement.
    const admitted = "EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)";
    const tables = ["external_identities", "mail_accounts", "connected_services", "usage_logs",
      "user_permissions", "service_access", "page_access"];
    const [recorded] = await db.batch([
      db.prepare(auditInsert + current).bind(...auditValues(auditId, action, details), ...expected),
      db.prepare(`DELETE FROM audit_logs WHERE (actor_user_id = ? OR target_user_id = ?) AND id != ? AND ${admitted}`)
        .bind(target.id, target.id, auditId, auditId),
      ...tables.map((table) => db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND ${admitted}`).bind(target.id, auditId)),
      db.prepare(`DELETE FROM users WHERE id = ? AND ${admitted}`).bind(target.id, auditId),
    ]);
    if (recorded.meta.changes !== 1) throw deletionConflict();
  }

  return { deletedUser: buildDeletedUserRecord(target), lifecycleJob, forcedLocalDeletion };
}
