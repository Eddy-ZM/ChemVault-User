import { adminWriteGuard } from "./adminWriteGuard";
import { getUserById } from "./db";
import { assertActorCanManageTarget, evaluatePermission, hasAdminRole, loadAccessSnapshot, makeAuditDetails } from "./permissions";
import { ApiError } from "./responses";
import { randomId } from "./security";
import type { Env, SystemRole, UserRole, UserRow, UserStatus } from "./types";
import {
  cleanOptionalText,
  normalizeEmail,
  validateEmail,
  validatePasswordStrength,
  validateRole,
  validateStatus,
  validateSystemRole,
} from "./validators";

export interface AdminCreateMailboxPayload {
  mailAddress: string;
  displayName: string | null;
  mailboxQuotaMb: number;
  aliases: string[];
}

export interface AdminCreateUserPayload {
  name: string;
  email: string;
  password: string | null;
  institution: string | null;
  fieldOfInterest: string | null;
  role: UserRole;
  systemRole: SystemRole;
  status: UserStatus;
  assignMailbox: boolean;
  mailAccount: AdminCreateMailboxPayload | null;
}

export function parseAdminCreateUserPayload(input: unknown): AdminCreateUserPayload {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError("VALIDATION_ERROR", "Provide the account details.", 400);
  }
  const payload = input as Record<string, unknown>;
  const name = typeof payload.name === "string" ? payload.name.trim().slice(0, 160) : "";
  const email = typeof payload.email === "string" ? normalizeEmail(payload.email) : "";
  const password = typeof payload.password === "string" ? payload.password : "";
  const role = validateRole(payload.role || "free");
  const systemRole = validateSystemRole(payload.systemRole || "user");
  const status = validateStatus(payload.status || "active");
  if (("assignMailbox" in payload && typeof payload.assignMailbox !== "boolean") ||
    (payload.assignMailbox === false && payload.mailAccount != null)) {
    throw new ApiError("VALIDATION_ERROR", "Confirm whether this account needs a mailbox.", 400);
  }
  const assignMailbox = Boolean(payload.assignMailbox || payload.mailAccount);

  if (!name) throw new ApiError("VALIDATION_ERROR", "Name is required.", 400);
  if (!validateEmail(email)) throw new ApiError("VALIDATION_ERROR", "A valid email is required.", 400);
  if (status === "deleted") throw new ApiError("VALIDATION_ERROR", "New users cannot be created as deleted.", 400);
  if (status === "deletion_pending") {
    throw new ApiError("VALIDATION_ERROR", "New users cannot be created with a pending deletion.", 400);
  }

  if (password) {
    const result = validatePasswordStrength(password);
    if (!result.ok) throw new ApiError("VALIDATION_ERROR", result.message, 400);
  }

  return {
    name,
    email,
    password: password || null,
    institution: cleanOptionalText(payload.institution, 180),
    fieldOfInterest: cleanOptionalText(payload.fieldOfInterest, 120),
    role,
    systemRole,
    status,
    assignMailbox,
    mailAccount: assignMailbox ? parseCreateMailboxPayload(payload.mailAccount, name) : null,
  };
}

export function assertActorCanCreateSystemRole(actor: UserRow, systemRole: SystemRole): void {
  const actorIsOwner = actor.system_role === "owner";
  const actorIsSuper = actor.system_role === "super_admin" || actorIsOwner;

  if (systemRole === "owner" && !actorIsOwner) {
    throw new ApiError("FORBIDDEN", "Only owner accounts can create owner accounts.", 403);
  }

  if (systemRole === "super_admin" && !actorIsSuper) {
    throw new ApiError("FORBIDDEN", "Only super admin or owner accounts can create super admin accounts.", 403);
  }
}

function parseCreateMailboxPayload(input: unknown, fallbackDisplayName: string): AdminCreateMailboxPayload {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError("VALIDATION_ERROR", "Provide the mailbox details.", 400);
  }
  const payload = input as Record<string, unknown>;
  const mailAddress = typeof payload.mailAddress === "string" ? normalizeEmail(payload.mailAddress) : "";
  const displayName =
    typeof payload.displayName === "string" ? payload.displayName.trim().slice(0, 160) || fallbackDisplayName : fallbackDisplayName;
  const mailboxQuotaMb = Number(payload.mailboxQuotaMb ?? 1024);

  if (!validateEmail(mailAddress)) throw new ApiError("VALIDATION_ERROR", "A valid mailbox address is required.", 400);
  if (!Number.isSafeInteger(mailboxQuotaMb) || mailboxQuotaMb < 0) {
    throw new ApiError("VALIDATION_ERROR", "Mailbox quota must be a non-negative integer.", 400);
  }

  return {
    mailAddress,
    displayName,
    mailboxQuotaMb,
    aliases: parseAliases(payload.aliases),
  };
}

function parseAliases(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => normalizeEmail(item))
    .filter((item) => validateEmail(item))
    .slice(0, 20);
}

type UserWritePermission = "admin:users:create" | "admin:users:edit" | "admin:users:disable" | "admin:users:delete"
  | "admin:roles:edit" | "admin:mail:view" | "admin:mail:edit";

// requireAdmin also admits a delegated viewer. Preserve the existing administrator
// shortcuts, but do not treat a view grant as permission to modify other users.
export async function requireUserWrites(env: Env, actor: UserRow, permissions: UserWritePermission[]) {
  const guard = adminWriteGuard(actor, permissions);
  if (hasAdminRole(actor)) return guard;
  const snapshot = await loadAccessSnapshot(env.DB, actor);
  if (permissions.some((key) => !evaluatePermission(actor, snapshot, key).allowed)) {
    throw new ApiError("FORBIDDEN", "You do not have permission for this account change.", 403);
  }
  return guard;
}

function accountConflict(): never {
  throw new ApiError("VALIDATION_ERROR", "This account changed. Review the latest details before trying again.", 409);
}

/** Optional for older clients. New clients bind each confirmation to the exact row they reviewed. */
export function checkAccountVersion(target: UserRow, input: unknown): asserts input is Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError("VALIDATION_ERROR", "Provide account fields as an object.", 400);
  }
  const payload = input as Record<string, unknown>;
  const expected = {
    expectedUserId: target.id,
    expectedUpdatedAt: target.updated_at,
    expectedStatus: target.status,
    expectedGlobalStatus: target.global_status,
    expectedRole: target.role,
    expectedSystemRole: target.system_role,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (Object.hasOwn(payload, key) && payload[key] !== value) accountConflict();
  }
}

export function assertOtherAccount(actor: UserRow, target: UserRow) {
  if (actor.id === target.id) {
    throw new ApiError("FORBIDDEN", "You cannot change your own access or delete yourself here.", 403);
  }
}

// Run immediately after the conditional update or insert in the same batch.
// A stale edit affects zero rows and therefore cannot record a successful write.
export function accountAuditStatement(input: {
  env: Env;
  request: Request;
  actorId: string;
  targetId: string;
  action: string;
  mailboxId?: string;
  details: Record<string, unknown>;
}) {
  const { env, request, actorId, targetId, action, mailboxId, details } = input;
  return env.DB.prepare(
    `INSERT INTO audit_logs (id, actor_user_id, target_user_id, action, resource_type, resource_id, details, ip, user_agent, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
  ).bind(
    randomId("audit"), actorId, targetId, action, mailboxId ? "mail_account" : "user", mailboxId || targetId,
    makeAuditDetails({ ...details, result: "success" }), request.headers.get("cf-connecting-ip"),
    request.headers.get("user-agent"), new Date().toISOString(),
  );
}

// Both the combined editor and the original single-field routes must enforce
// identical lifecycle, role, and version checks.
export async function updateManagedUser(
  env: Env,
  request: Request,
  actor: UserRow,
  target: UserRow,
  payload: unknown,
  scope: "user" | "role" | "status",
) {
  checkAccountVersion(target, payload);
  if ([target.status, target.global_status].some((state) => state === "deleted" || state === "deletion_pending")) {
    throw new ApiError("VALIDATION_ERROR", "This account is in the deletion process and cannot be edited.", 409);
  }
  const fields = new Map<string, string | null>();
  const permissions: UserWritePermission[] = [];
  let role: UserRole | undefined;
  let systemRole: SystemRole | undefined;
  let status: UserStatus | undefined;
  let globalStatus: UserStatus | undefined;

  if (scope === "role" || (scope === "user" && Object.hasOwn(payload, "role"))) {
    role = validateRole(payload.role);
    fields.set("role", role);
  }
  if (scope === "user" && Object.hasOwn(payload, "systemRole")) {
    systemRole = validateSystemRole(payload.systemRole);
    fields.set("system_role", systemRole);
  }
  if (role || systemRole) {
    assertOtherAccount(actor, target);
    assertActorCanManageTarget({ actor, target, action: "update_role", nextSystemRole: systemRole });
    permissions.push("admin:roles:edit");
  }
  if (scope === "status" || (scope === "user" && Object.hasOwn(payload, "status"))) {
    status = validateStatus(payload.status);
    fields.set("status", status);
    globalStatus = status;
  }
  if (scope === "user" && Object.hasOwn(payload, "globalStatus")) {
    globalStatus = validateStatus(payload.globalStatus);
  }
  const disabling = [status, globalStatus].some((state) => state && state !== "active");
  if (globalStatus) {
    if ([status, globalStatus].some((state) => state === "deleted" || state === "deletion_pending")) {
      throw new ApiError("VALIDATION_ERROR", "Use the deletion endpoint for deletion lifecycle states.", 409);
    }
    assertOtherAccount(actor, target);
    assertActorCanManageTarget({ actor, target, action: disabling ? "delete" : "update_status" });
    fields.set("global_status", globalStatus);
    permissions.push(disabling ? "admin:users:disable" : "admin:users:edit");
  }
  if (scope === "user" && (Object.hasOwn(payload, "name") || Object.hasOwn(payload, "institution"))) {
    assertActorCanManageTarget({ actor, target, action: "update_status" });
    permissions.push("admin:users:edit");
    if (Object.hasOwn(payload, "name")) {
      const name = cleanOptionalText(payload.name, 160);
      if (!name) throw new ApiError("VALIDATION_ERROR", "Name cannot be empty.", 400);
      fields.set("name", name);
    }
    if (Object.hasOwn(payload, "institution")) fields.set("institution", cleanOptionalText(payload.institution, 180));
  }
  if (!fields.size) throw new ApiError("VALIDATION_ERROR", "No user fields were provided.", 400);
  const guard = await requireUserWrites(env, actor, permissions);

  const previous = Date.parse(target.updated_at);
  fields.set("updated_at", new Date(Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0)).toISOString());
  const assignments = Array.from(fields.keys(), (key) => `${key} = ?`).join(", ");
  const update = env.DB.prepare(
    `UPDATE users SET ${assignments}
       WHERE id = ? AND updated_at = ? AND role = ? AND COALESCE(system_role, 'user') = ?
         AND status = ? AND COALESCE(global_status, status, 'active') = ? AND ${guard.sql}`,
  ).bind(...fields.values(), target.id, target.updated_at, target.role, target.system_role, target.status, target.global_status, ...guard.values);

  const changes = [
    { field: "role", before: target.role, after: role },
    { field: "systemRole", before: target.system_role, after: systemRole },
    { field: "status", before: target.status, after: status },
    { field: "globalStatus", before: target.global_status, after: globalStatus },
  ].filter((change) => change.after !== undefined && change.before !== change.after);
  const audit = accountAuditStatement({
    env, request, actorId: actor.id, targetId: target.id,
    action: scope === "user" ? "user.update" : `user.${scope}.update`,
    details: { role, systemRole, status: globalStatus, changes },
  });
  const [result] = await env.DB.batch([
    update, audit,
    ...(disabling ? [env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND changes() = 1").bind(target.id)] : []),
  ]);
  if (result.meta.changes !== 1) accountConflict();
  const updated = await getUserById(env.DB, target.id);
  if (!updated) throw new ApiError("VALIDATION_ERROR", "User not found after update.", 404);
  return updated;
}
