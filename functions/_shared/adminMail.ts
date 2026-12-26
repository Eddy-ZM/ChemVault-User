import { adminWriteGuard } from "./adminWriteGuard";
import { isMailRecord } from "./adminMailValidation";
import { getUserById } from "./db";
import {
  assertActorCanManageTarget,
  evaluatePermission,
  hasAdminRole,
  loadAccessSnapshot,
  makeAuditDetails,
  requireAdmin,
  toPublicMailAccount,
} from "./permissions";
import { ApiError, readJson } from "./responses";
import { randomId } from "./security";
import type { Env, MailAccountRow, SystemRole, UserRow } from "./types";

export async function mailAuthority(db: D1Database, user: UserRow) {
  if (hasAdminRole(user)) return { canView: true, canEdit: true };
  const snapshot = await loadAccessSnapshot(db, user);
  const canView = evaluatePermission(user, snapshot, "admin:mail:view").allowed;
  return { canView, canEdit: canView && evaluatePermission(user, snapshot, "admin:mail:edit").allowed };
}

export async function requireMailAdmin(env: Env, request: Request, mode: "view" | "edit") {
  const { user } = await requireAdmin(env, request);
  const { canView, canEdit } = await mailAuthority(env.DB, user);
  if (!canView || (mode === "edit" && !canEdit)) {
    throw new ApiError("FORBIDDEN", `You need Mail administration ${mode} access.`, 403);
  }
  return { user, canEdit };
}

export async function readMailPayload(request: Request) {
  const input = await readJson(request);
  if (!isMailRecord(input)) throw new ApiError("VALIDATION_ERROR", "A JSON object is required.");
  return input;
}

export function validateMailInput<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw new ApiError("VALIDATION_ERROR", error instanceof Error ? error.message : "Invalid mail record.");
  }
}

export function mailboxReadOnlyReason(actor: SystemRole, target: SystemRole, status: string, globalStatus: string) {
  if ([status, globalStatus].includes("deletion_pending")) return "The main account is pending deletion.";
  if (target === "owner" && actor !== "owner") return "Only an owner can manage this mailbox.";
  if (target === "super_admin" && actor !== "owner" && actor !== "super_admin") {
    return "This mailbox requires a super admin or owner.";
  }
  return null;
}

export function mailConflict() {
  return new ApiError("VALIDATION_ERROR", "The mailbox or main account changed. Review the latest record before saving.", 409);
}

export async function requireMailboxTarget(db: D1Database, actor: UserRow, id: string, payload: Record<string, unknown>) {
  const target = await getUserById(db, id);
  if (!target || target.status === "deleted" || target.global_status === "deleted") {
    throw new ApiError("VALIDATION_ERROR", "Main account not found.", 404);
  }
  assertActorCanManageTarget({ actor, target, action: "mail" });
  if (target.status === "deletion_pending" || target.global_status === "deletion_pending") {
    throw new ApiError("USER_DELETION_PENDING", "The main account is pending deletion.", 409);
  }
  if (("userId" in payload && payload.userId !== target.id)
    || ("expectedUserUpdatedAt" in payload && payload.expectedUserUpdatedAt !== target.updated_at)) {
    throw mailConflict();
  }
  return target;
}

// Keep the target's identity, role and lifecycle checks valid through the write.
export function matchingMailTarget(target: UserRow, actor: UserRow) {
  const guard = adminWriteGuard(actor, ["admin:mail:view", "admin:mail:edit"]);
  const sql = `EXISTS (
  SELECT 1 FROM users WHERE id = ? AND updated_at = ? AND status = ?
    AND COALESCE(global_status, status) = ? AND COALESCE(system_role, 'user') = ?
) AND ${guard.sql}`;
  return { sql, values: [target.id, target.updated_at, target.status, target.global_status, target.system_role, ...guard.values] };
}

export function mailboxRevision(previous: string) {
  const time = Date.parse(previous);
  return new Date(Math.max(Date.now(), Number.isFinite(time) ? time + 1 : 0)).toISOString();
}

export async function writeMailbox(input: {
  db: D1Database;
  statement: D1PreparedStatement;
  request: Request;
  actor: UserRow;
  target: UserRow;
  action: "create" | "update" | "delete";
  id: string;
  details: Record<string, unknown>;
}) {
  const { db, statement, request, actor, target, action, id, details } = input;
  // Both statements run in a single D1 transaction. A stale conditional write has
  // zero changes, so it cannot produce a successful audit event.
  const audit = db.prepare(`INSERT INTO audit_logs
      (id, actor_user_id, target_user_id, action, resource_type, resource_id, details, ip, user_agent, created_at)
    SELECT ?, ?, ?, ?, 'mail_account', ?, ?, ?, ?, ? WHERE changes() = 1`)
    .bind(randomId("audit"), actor.id, target.id, "mail_account." + action, id,
      makeAuditDetails({ ...details, result: "success" }), request.headers.get("cf-connecting-ip"),
      request.headers.get("user-agent"), new Date().toISOString());

  let result: D1Result<MailAccountRow>;
  try {
    [result] = await db.batch<MailAccountRow>([statement, audit]);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed: mail_accounts\.mail_address/i.test(error.message)) {
      throw new ApiError("EMAIL_ALREADY_EXISTS", "That mail address is already assigned. Choose another address.", 409);
    }
    throw error;
  }
  const row = result.results[0];
  if (!row || row.id !== id || row.user_id !== target.id) throw mailConflict();
  return toPublicMailAccount(row);
}
