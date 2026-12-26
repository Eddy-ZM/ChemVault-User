import { isRetiredPermissionKey, qtmPermission } from "./accessPolicy";
import { adminWriteGuard } from "./adminWriteGuard";
import { evaluatePermission, hasAdminRole, loadAccessSnapshot } from "./permissions";
import { ApiError } from "./responses";
import { randomId } from "./security";
import type { PermissionDefinition, UserRow } from "./types";

export async function canEditDefinitions(db: D1Database, actor: UserRow) {
  return hasAdminRole(actor) || evaluatePermission(actor, await loadAccessSnapshot(db, actor), "admin:permissions:edit").allowed;
}

export function publicDefinition(row: PermissionDefinition) {
  return {
    id: row.id, key: row.key, name: row.name,
    description: row.description, category: row.category, createdAt: row.created_at,
  };
}

// A duplicate key or stale edit must not leave a successful audit event.
export async function writeDefinition(
  db: D1Database, request: Request, actor: UserRow, row: PermissionDefinition, previous?: PermissionDefinition,
) {
  if (!await canEditDefinitions(db, actor)) throw new ApiError("FORBIDDEN", "Permission editing access is required.", 403);
  if (row.key === qtmPermission) throw new ApiError("FORBIDDEN", "QTM Workspace is managed separately.", 403);
  if (isRetiredPermissionKey(row.key)) throw new ApiError("VALIDATION_ERROR", "This permission has been retired.", 400);
  const guard = adminWriteGuard(actor, ["admin:permissions:edit"]);
  const statement = previous
    ? db.prepare(`UPDATE permissions SET name = ?, description = ?, category = ?
                  WHERE id = ? AND key = ? AND name = ? AND category = ? AND description IS ? AND ${guard.sql}`)
      .bind(row.name, row.description, row.category, row.id, row.key, previous.name, previous.category, previous.description, ...guard.values)
    : db.prepare(`INSERT INTO permissions (id, key, name, description, category, created_at)
                  SELECT ?, ?, ?, ?, ?, ? WHERE ${guard.sql} ON CONFLICT(key) DO NOTHING`)
      .bind(row.id, row.key, row.name, row.description, row.category, row.created_at, ...guard.values);
  const audit = db.prepare(`INSERT INTO audit_logs (id, actor_user_id, action, resource_type, resource_id, details, ip, user_agent, created_at)
    SELECT ?, ?, ?, 'permission', ?, ?, ?, ?, ? WHERE changes() = 1`)
    .bind(randomId("audit"), actor.id, previous ? "permission.update" : "permission.create", row.id,
      JSON.stringify({ key: row.key, result: "success" }), request.headers.get("cf-connecting-ip"),
      request.headers.get("user-agent"), new Date().toISOString());
  const [result] = await db.batch([statement, audit]);
  if (result.meta.changes !== 1) throw new ApiError("VALIDATION_ERROR", previous
    ? "This definition changed. Review the latest description before saving." : "Permission key already exists.", 409);
  const saved = await db.prepare("SELECT * FROM permissions WHERE id = ?").bind(row.id).first<PermissionDefinition>();
  if (!saved || saved.key !== row.key || saved.description !== row.description || saved.name !== row.name || saved.category !== row.category) {
    throw new ApiError("VALIDATION_ERROR", "The saved definition changed. Reload to check the latest values.", 409);
  }
  return publicDefinition(saved);
}
