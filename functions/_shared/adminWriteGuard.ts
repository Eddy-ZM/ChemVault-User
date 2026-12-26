import { hasConsoleRole } from "./accessPolicy";
import type { UserRow } from "./types";

/**
 * Place in the first conditional write of the D1 batch, after the normal handler
 * has authorized the operation. A stale actor cannot admit a write or its audit.
 * Scope is limited to the ordinary admin:* keys (no SSO or identity exceptions).
 */
export function adminWriteGuard(
  actor: Pick<UserRow, "id" | "role" | "system_role">,
  permissions: readonly string[],
): { sql: string; values: string[] } {
  const values = [actor.id, actor.role, actor.system_role];
  const delegated = !hasConsoleRole(actor.role, actor.system_role);
  if (delegated) values.push(JSON.stringify([...new Set(["admin:users:view", ...permissions])]));
  // A direct deny or role deny takes precedence over either source of allow.
  const grants = delegated ? `AND NOT EXISTS (
    SELECT 1 FROM json_each(?) AS needed
    LEFT JOIN user_permissions AS direct ON direct.user_id = operator.id AND direct.permission_key = needed.value
    LEFT JOIN role_permissions AS inherited ON inherited.system_role = COALESCE(operator.system_role, 'user')
      AND inherited.permission_key = needed.value
    WHERE direct.effect = 'deny' OR inherited.effect = 'deny'
      OR (COALESCE(direct.effect, '') <> 'allow' AND COALESCE(inherited.effect, '') <> 'allow')
  )` : "";
  return {
    sql: `EXISTS (SELECT 1 FROM users AS operator WHERE operator.id = ? AND operator.role = ?
      AND COALESCE(operator.system_role, 'user') = ? AND operator.status = 'active'
      AND COALESCE(operator.global_status, operator.status) = 'active' ${grants})`,
    values,
  };
}
