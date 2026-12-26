import { codexAccessPermission } from "./permissionCatalog";
import {
  decidePage,
  qtmPermission,
  decidePermission,
  decideService,
  hasConsoleRole,
  isMailRoleManagedPermissionKey,
  isMailRoleManagedServiceKey,
  isRetiredPageKey,
  isRetiredPermissionKey,
  isRetiredServiceKey,
  type AccessDecision,
  type AccessRules,
} from "./accessPolicy";
import { isQtmOwner, isQtmOwnerId, qtmIssuerSql } from "./qtmAccess";
import { requireUser } from "./auth";
import { publicUserColumns } from "./db";
import { ApiError } from "./responses";
import { randomId } from "./security";
import type {
  AccessSnapshot,
  AccessStatus,
  Env,
  MailAccountRow,
  PermissionEffect,
  PermissionGrant,
  PublicMailAccount,
  SystemRole,
  UserRow,
} from "./types";
import { isUomMailSystemBootstrapUser, uomMailSystemPermissions } from "./uomMailAccess";
import { isUserActive } from "./userStatus";

export { isMailRoleManagedPermissionKey, isMailRoleManagedServiceKey };
export type { AccessDecision, AccessReason } from "./accessPolicy";

const secretKeys = new Set([
  "password",
  "password_hash",
  "token",
  "token_hash",
  "session",
  "jwt",
  "JWT_SECRET",
  "MAIL_SYSTEM_SYNC_SECRET",
]);

export function isInactiveUser(user: Pick<UserRow, "status" | "global_status">): boolean {
  return !isUserActive(user);
}

export function isSuperUser(user: Pick<UserRow, "system_role" | "source">): boolean {
  return user.system_role === "owner" || user.system_role === "super_admin";
}

function accessRules(user: Omit<UserRow, "password_hash">, snapshot: AccessSnapshot): AccessRules {
  return {
    ...snapshot,
    active: !isInactiveUser(user),
    systemRole: user.system_role,
    bootstrapPermissions: [
      ...(isUomMailSystemBootstrapUser(user) ? uomMailSystemPermissions : []),
      ...(isQtmOwner(user) ? [qtmPermission] : []),
    ],
  };
}

export function evaluatePermission(user: UserRow, snapshot: AccessSnapshot, permissionKey: string): AccessDecision {
  return decidePermission(accessRules(user, snapshot), permissionKey);
}

export function canAccessService(user: UserRow, snapshot: AccessSnapshot, serviceKey: string): AccessDecision {
  return decideService(accessRules(user, snapshot), serviceKey);
}

export function canAccessPage(user: UserRow, snapshot: AccessSnapshot, pageKey: string): AccessDecision {
  return decidePage(accessRules(user, snapshot), pageKey);
}

export function evaluateAccessCheck(
  user: UserRow,
  snapshot: AccessSnapshot,
  input: { permission?: string | null; service?: string | null; page?: string | null },
): AccessDecision {
  // Only check the dimensions the caller requested. A permission must not
  // short-circuit an explicitly supplied service or page restriction.
  const rules = accessRules(user, snapshot);
  if (input.service) {
    const service = decideService(rules, input.service);
    if (!service.allowed || (!input.page && !input.permission)) return service;
  }
  if (input.page) {
    const page = decidePage(rules, input.page);
    if (!page.allowed || !input.permission) return page;
  }
  if (input.permission) return decidePermission(rules, input.permission);
  return { allowed: false, reason: "missing_permission" };
}

// Grant provenance is computed on the server, never taken from the request.
// Hide legacy allows from the editor so the owner can explicitly approve
// them. Leave every deny in force, regardless of its origin.
export function directGrant(key: string, effect: PermissionEffect, issuer?: string | null): PermissionGrant[] {
  if (key === qtmPermission && effect === "allow") {
    return isQtmOwnerId(issuer) ? [{ key, effect, qtmOwnerApproved: true }] : [];
  }
  return isMailRoleManagedPermissionKey(key) || isRetiredPermissionKey(key) ? [] : [{ key, effect }];
}

export async function loadAccessSnapshot(db: D1Database, user: UserRow): Promise<AccessSnapshot> {
  const [rolePermissions, userPermissions, services, pages] = await Promise.all([
    db
      .prepare(`SELECT permission_key AS key, effect FROM role_permissions WHERE system_role = ?`)
      .bind(user.system_role || "user")
      .all<{ key: string; effect: PermissionEffect }>(),
    db
      .prepare(`SELECT permission_key AS key, effect, ${qtmIssuerSql} AS issuer FROM user_permissions WHERE user_id = ?`)
      .bind(user.id)
      .all<{ key: string; effect: PermissionEffect; issuer: string | null }>(),
    db
      .prepare(`SELECT service_key AS key, status FROM service_access WHERE user_id = ?`)
      .bind(user.id)
      .all<{ key: string; status: AccessStatus }>(),
    db
      .prepare(`SELECT page_key AS key, status FROM page_access WHERE user_id = ?`)
      .bind(user.id)
      .all<{ key: string; status: AccessStatus }>(),
  ]);

  return {
    rolePermissions: (rolePermissions.results || []).filter(({ key }) => !isMailRoleManagedPermissionKey(key) && !isRetiredPermissionKey(key)),
    userPermissions: (userPermissions.results || []).flatMap(({ key, effect, issuer }) => directGrant(key, effect, issuer)),
    services: (services.results || []).filter(({ key }) => !isMailRoleManagedServiceKey(key) && !isRetiredServiceKey(key)),
    pages: (pages.results || []).filter(({ key }) => !isRetiredPageKey(key)),
  };
}

/** Derive grants from the same snapshot and deny precedence as single checks. */
export function effectivePermissionKeys(
  user: Omit<UserRow, "password_hash">,
  snapshot: AccessSnapshot,
  definitions: readonly { key: string }[],
): string[] {
  if (isInactiveUser(user)) return [];
  const rules = accessRules(user, snapshot);
  const candidates = isSuperUser(user) ? definitions : [...snapshot.rolePermissions, ...snapshot.userPermissions];
  const keys = new Set([...candidates.map(({ key }) => key), ...uomMailSystemPermissions, qtmPermission, codexAccessPermission]);
  return [...keys].filter((key) => decidePermission(rules, key).allowed).sort();
}

export async function loadEffectivePermissionKeys(db: D1Database, user: UserRow): Promise<string[]> {
  if (isInactiveUser(user)) return [];
  const snapshot = await loadAccessSnapshot(db, user);
  const definitions = isSuperUser(user)
    ? (await db.prepare(`SELECT key FROM permissions ORDER BY key`).all<{ key: string }>()).results
    : [];
  return effectivePermissionKeys(user, snapshot, definitions);
}

export async function loadUserMailAccount(db: D1Database, userId: string): Promise<PublicMailAccount | null> {
  const row = await db
    .prepare(`SELECT * FROM mail_accounts WHERE user_id = ? AND mail_status != 'deleted' ORDER BY created_at DESC LIMIT 1`)
    .bind(userId)
    .first<MailAccountRow>();
  return row ? toPublicMailAccount(row) : null;
}

export async function enrichPublicUser<T extends { id: string }>(db: D1Database, user: T & UserRow) {
  const [permissions, services, pages, mailAccount] = await Promise.all([
    loadEffectivePermissionKeys(db, user),
    db
      .prepare(`SELECT service_key FROM service_access WHERE user_id = ? AND status = 'active' AND service_key != 'chemvault_mail' ORDER BY service_key`)
      .bind(user.id)
      .all<{ service_key: string }>(),
    db
      .prepare(`SELECT page_key FROM page_access WHERE user_id = ? AND status = 'active' ORDER BY page_key`)
      .bind(user.id)
      .all<{ page_key: string }>(),
    loadUserMailAccount(db, user.id),
  ]);

  return {
    permissions,
    services: [
      ...(services.results || []).map((row) => row.service_key).filter((key) => key !== "qtm" && !isRetiredServiceKey(key)),
      ...(permissions.includes(qtmPermission) ? ["qtm"] : []),
    ],
    pages: (pages.results || []).map((row) => row.page_key).filter((key) => !isRetiredPageKey(key)),
    mailAccount,
  };
}

export async function requirePermission(env: Env, request: Request, permissionKey: string) {
  const context = await requireUser(env, request);
  const snapshot = await loadAccessSnapshot(env.DB, context.user);
  const decision = evaluatePermission(context.user, snapshot, permissionKey);
  if (!decision.allowed) throw new ApiError("FORBIDDEN", "Required permission is missing.", 403);
  return { ...context, snapshot, decision };
}

export function hasAdminRole(user: Pick<UserRow, "role" | "system_role">): boolean {
  return hasConsoleRole(user.role, user.system_role);
}

export async function requireAdmin(env: Env, request: Request) {
  const context = await requireUser(env, request);
  if (hasAdminRole(context.user)) return context;

  const snapshot = await loadAccessSnapshot(env.DB, context.user);
  const decision = evaluatePermission(context.user, snapshot, "admin:users:view");
  if (!decision.allowed) throw new ApiError("FORBIDDEN", "Admin access is required.", 403);
  return context;
}

export async function requireSuperAdmin(env: Env, request: Request) {
  const context = await requireUser(env, request);
  if (context.user.system_role !== "super_admin" && context.user.system_role !== "owner") {
    throw new ApiError("FORBIDDEN", "Super admin access is required.", 403);
  }
  return context;
}

export function assertActorCanManageTarget(input: {
  actor: UserRow;
  target: Omit<UserRow, "password_hash">;
  action: "update_role" | "update_status" | "delete" | "permissions" | "mail";
  nextSystemRole?: SystemRole;
}) {
  const { actor, target, action, nextSystemRole } = input;
  const actorIsOwner = actor.system_role === "owner";
  const actorIsSuper = actor.system_role === "super_admin" || actorIsOwner;
  const targetProtected = target.system_role === "owner" || target.system_role === "super_admin";

  if (nextSystemRole === "owner" && !actorIsOwner) {
    throw new ApiError("FORBIDDEN", "Only owner accounts can grant owner access.", 403);
  }

  if (nextSystemRole === "super_admin" && !actorIsSuper) {
    throw new ApiError("FORBIDDEN", "Only super admin or owner accounts can grant super admin access.", 403);
  }

  if (target.system_role === "owner" && nextSystemRole && nextSystemRole !== "owner") {
    throw new ApiError("FORBIDDEN", "Owner accounts cannot be downgraded.", 403);
  }

  if (target.system_role === "owner" && !actorIsOwner) {
    throw new ApiError("FORBIDDEN", "Owner accounts cannot be modified by this actor.", 403);
  }

  if (targetProtected && !actorIsSuper) {
    throw new ApiError("FORBIDDEN", "Super admin or owner access is required for this target.", 403);
  }

  if (actor.id === target.id && (nextSystemRole === "super_admin" || nextSystemRole === "owner") && !actorIsOwner) {
    throw new ApiError("FORBIDDEN", "Admins cannot promote themselves to super admin or owner.", 403);
  }

  if (action === "delete" && target.system_role === "owner") {
    throw new ApiError("FORBIDDEN", "Owner accounts cannot be deleted.", 403);
  }
}

export function makeAuditDetails(details: Record<string, unknown>): string {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (!secretKeys.has(key)) safe[key] = value;
  }
  return JSON.stringify(safe);
}

export async function writeAuditLog(input: {
  env: Env;
  request: Request;
  actorUserId?: string | null;
  targetUserId?: string | null;
  action: string;
  resourceType?: string | null;
  resourceId?: string | null;
  details?: Record<string, unknown>;
}) {
  await input.env.DB.prepare(
    `INSERT INTO audit_logs (
      id, actor_user_id, target_user_id, action, resource_type, resource_id, details, ip, user_agent, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      randomId("audit"),
      input.actorUserId || null,
      input.targetUserId || null,
      input.action,
      input.resourceType || null,
      input.resourceId || null,
      input.details ? makeAuditDetails(input.details) : null,
      input.request.headers.get("cf-connecting-ip"),
      input.request.headers.get("user-agent"),
      new Date().toISOString(),
    )
    .run();
}

export function toPublicMailAccount(row: MailAccountRow): PublicMailAccount & { aliasesUnreadable?: boolean } {
  // Invalid legacy data should not make a user or the whole mailbox directory unavailable.
  let aliases: unknown;
  try {
    aliases = row.aliases ? JSON.parse(row.aliases) : [];
  } catch {
    aliases = null;
  }
  const readableAliases = Array.isArray(aliases) && aliases.every((alias) => typeof alias === "string") ? aliases : null;
  return {
    id: row.id,
    userId: row.user_id,
    mailAddress: row.mail_address,
    displayName: row.mail_display_name,
    mailRole: row.mail_role,
    mailStatus: row.mail_status,
    canSend: Boolean(row.can_send),
    canReceive: Boolean(row.can_receive),
    canLoginMail: Boolean(row.can_login_mail),
    mailboxQuotaMb: row.mailbox_quota_mb,
    aliases: readableAliases ?? [],
    ...(!readableAliases && { aliasesUnreadable: true }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function loadAdminUser(db: D1Database, id: string): Promise<UserRow | null> {
  return await db.prepare(`SELECT ${publicUserColumns}, password_hash FROM users WHERE id = ? LIMIT 1`).bind(id).first<UserRow>();
}
