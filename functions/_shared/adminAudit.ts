import { evaluatePermission, hasAdminRole, loadAccessSnapshot } from "./permissions";
import type { UserRow } from "./types";

export async function canViewAudit(db: D1Database, actor: UserRow): Promise<boolean> {
  if (hasAdminRole(actor)) return true;
  return evaluatePermission(actor, await loadAccessSnapshot(db, actor), "admin:audit:view").allowed;
}

const accountRoles = ["free", "pro", "admin"];
const systemRoles = ["user", "staff", "service_admin", "admin", "super_admin", "owner"];
// Only fixed enum values go into this SQL. Keep the filter and audit formatter in agreement.
const roleDiff = (field: "role" | "systemRole", values: string[]) => {
  const allowed = "('" + values.join("', '") + "')";
  return `(json_extract(change.value, '$.field') = '${field}'
    AND json_extract(change.value, '$.before') IN ${allowed}
    AND json_extract(change.value, '$.after') IN ${allowed})`;
};

// Count explicit role events and recorded role diffs only. A historic submitted snapshot
// cannot establish that a role changed. Both the dashboard and its drill-down use this filter.
export const roleEventWhere = `((a.action = 'user.role.update' AND
    json_type(CASE WHEN json_valid(a.details) THEN a.details ELSE '{}' END, '$.changes') IS NULL) OR
  (a.action IN ('user.update', 'user.role.update') AND EXISTS (
    SELECT 1 FROM json_each(CASE WHEN json_valid(a.details) THEN a.details ELSE '{}' END, '$.changes') change
    WHERE CASE WHEN change.type = 'object' AND typeof(change.key) = 'integer' THEN
      json_extract(change.value, '$.before') <> json_extract(change.value, '$.after')
      AND (${roleDiff("role", accountRoles)} OR ${roleDiff("systemRole", systemRoles)})
      ELSE 0 END
  )))`;

// Audit records outlive users. Never infer an actor or an outcome from a missing join.
export const adminAuditSelect = `SELECT a.id, a.actor_user_id, a.target_user_id, a.action, a.resource_type,
  a.resource_id, a.details, a.created_at, actor.name AS actor_name, target.name AS target_name
  FROM audit_logs a
  LEFT JOIN users actor ON actor.id = a.actor_user_id AND actor.status != 'deleted' AND COALESCE(actor.global_status, actor.status) != 'deleted'
  LEFT JOIN users target ON target.id = a.target_user_id AND target.status != 'deleted' AND COALESCE(target.global_status, target.status) != 'deleted'`;

export interface AdminAuditRow {
  id: string;
  actor_user_id: string | null;
  actor_name?: string | null;
  target_user_id: string | null;
  target_name?: string | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  created_at: string;
  details: string | null;
}

type RecordData = Record<string, unknown>;
function isRecord(data: unknown): data is RecordData {
  return Boolean(data && typeof data === "object" && !Array.isArray(data));
}

const keyPattern = /^[a-z][a-z0-9_.:-]{0,180}$/i;
const rolesAndStates = new Set([
  "allow", "deny", "inherit", "active", "disabled", "suspended", "deletion_pending", "deleted",
  ...accountRoles, ...systemRoles,
  "mailbox_user", "mailbox_admin", "mailbox_super", "pending", "completed", "failed", "running",
]);
const fields = new Set(["role", "systemRole", "status", "globalStatus", "mailRole", "mailStatus", "mailboxQuotaMb"]);
const state = (value: unknown) => typeof value === "string" && rolesAndStates.has(value);
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function safeChange(entry: unknown) {
  if (!isRecord(entry)) return [];
  const { field, before, after } = entry;
  if (typeof field !== "string" || !keyPattern.test(field)) return [];
  if (!fields.has(field) && !/^(permission|service|page):.+/.test(field)) return [];
  const roles = field === "role" ? accountRoles : field === "systemRole" ? systemRoles : null;
  const valid = roles ? (value: unknown) => typeof value === "string" && roles.includes(value) :
    field === "mailboxQuotaMb" ? count : state;
  return before !== after && valid(before) && valid(after) ? [{ field, before, after }] : [];
}

/** Return only structured operational fields, even for legacy or externally supplied records.
 * Free text, account addresses, provider data and nested unknown fields are never forwarded. */
export function safeAuditDetails(raw: string | null): RecordData | null {
  if (!raw) return null;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!isRecord(data)) return null;
  const safe: RecordData = {};
  if (typeof data.result === "string" && ["success", "failed", "pending", "completed", "denied", "skipped", "unavailable"].includes(data.result)) {
    safe.result = data.result;
  }
  for (const field of fields) {
    if (field === "mailboxQuotaMb" ? count(data[field]) : state(data[field])) safe[field] = data[field];
  }
  for (const field of ["created", "updated", "skipped", "failed"]) {
    if (count(data[field])) safe[field] = data[field];
  }
  if (typeof data.key === "string" && keyPattern.test(data.key)) safe.key = data.key;
  if (Array.isArray(data.changes)) {
    const changes = data.changes.flatMap(safeChange);
    if (changes.length) safe.changes = changes;
  }
  for (const [name, id, value] of [
    ["permissions", "key", "effect"], ["services", "serviceKey", "status"], ["pages", "pageKey", "status"],
  ]) {
    const entries = data[name];
    if (!Array.isArray(entries)) continue;
    safe[name] = entries.flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const key = entry[id];
      return typeof key === "string" && keyPattern.test(key) && state(entry[value])
        ? [{ [id]: key, [value]: entry[value] }] : [];
    });
  }
  return Object.keys(safe).length ? safe : null;
}

// Historical identifiers can contain provider data. Only expose ordinary
// opaque IDs and operational event keys in the expanded technical view.
function auditId(value: string | null) {
  return value && /^[a-z0-9_.:-]{1,180}$/i.test(value) ? value : null;
}

export function serializeAdminAudit(row: AdminAuditRow) {
  return {
    id: auditId(row.id) || "",
    actorUserId: auditId(row.actor_user_id),
    actorName: row.actor_name ?? null,
    targetUserId: auditId(row.target_user_id),
    targetName: row.target_name ?? null,
    action: auditId(row.action) || "unknown.event",
    resourceType: auditId(row.resource_type),
    resourceId: auditId(row.resource_id),
    details: safeAuditDetails(row.details),
    createdAt: row.created_at,
  };
}
