// Pure access decisions for the server and the admin preview. This module must
// not import the worker, identity allowlists, credentials or database types.
export type AccessReason =
  | "allowed_by_default"
  | "allowed_by_owner"
  | "allowed_by_super_admin"
  | "allowed_by_user_permission"
  | "allowed_by_role_permission"
  | "allowed_by_bootstrap_identity"
  | "allowed_by_service_access"
  | "allowed_by_page_access"
  | "denied_by_user_permission"
  | "denied_by_role_permission"
  | "user_inactive"
  | "service_disabled"
  | "page_disabled"
  | "missing_permission"
  | "missing_service_access"
  | "missing_page_access";

export interface AccessDecision {
  allowed: boolean;
  reason: AccessReason;
}

// The console uses the legacy account role as well as system roles. A policy
// grant alone can enable specific endpoints, but does not create a console route.
export function hasConsoleRole(role?: string, systemRole?: string): boolean {
  return role === "admin" || systemRole === "admin" || systemRole === "super_admin" || systemRole === "owner";
}

export function isMailRoleManagedServiceKey(serviceKey: string): boolean {
  return serviceKey === "chemvault_mail";
}

export function isMailRoleManagedPermissionKey(permissionKey: string): boolean {
  return permissionKey === "service:chemvault_mail:access" || permissionKey.startsWith("mail:");
}

// Old grants can remain in shared account databases after a service closes.
// Match only the former web products, never generic application or Lab keys.
export function isRetiredServiceKey(key: string): boolean {
  return key === "chemvault_app" || key === "chemvault_extract";
}

export function isRetiredPermissionKey(key: string): boolean {
  return key === "service:chemvault_app:access" || key === "service:chemvault_extract:access" || key === "page:extract:view";
}

export function isRetiredPageKey(key: string): boolean {
  return key === "extract";
}

export const pageServiceMap: Record<string, string> = {
  admin: "chemvault_admin",
  admin_audit: "chemvault_admin",
  admin_mail: "chemvault_admin",
  admin_permissions: "chemvault_admin",
  admin_services: "chemvault_admin",
  admin_users: "chemvault_admin",
  main_admin: "chemvault_main_admin",
  main_admin_forms: "chemvault_main_admin",
  main_admin_leads: "chemvault_main_admin",
  dashboard: "chemvault_user",
  docs: "chemvault_docs",
  file: "chemvault_file",
  model: "chemvault_model",
  molecule: "chemvault_molecule",
  notif: "chemvault_notif",
  plan: "chemvault_user",
  profile: "chemvault_user",
  security: "chemvault_user",
};

export const qtmPermission = "service:qtm:access" as const;
const representativeService = "uom-su-mail-system";
const representativeEntry = "service:uom-su-mail-system:access";
const representativeFeatures = "feature:uom-su-mail-system:full_access";
const workspaceSignIn = "codex.access";

interface Grant {
  key: string;
  effect: "allow" | "deny";
  qtmOwnerApproved?: boolean;
}

export interface AccessRules {
  active: boolean;
  systemRole: string;
  bootstrapPermissions: readonly string[];
  rolePermissions: readonly Grant[];
  userPermissions: readonly Grant[];
  services: readonly { key: string; status: string }[];
  pages: readonly { key: string; status: string }[];
}

function privilegedDecision(systemRole: string): AccessDecision | null {
  if (systemRole === "owner") return { allowed: true, reason: "allowed_by_owner" };
  if (systemRole === "super_admin") return { allowed: true, reason: "allowed_by_super_admin" };
  return null;
}

export function decidePermission(rules: AccessRules, key: string): AccessDecision {
  if (!rules.active) return { allowed: false, reason: "user_inactive" };
  if (isMailRoleManagedPermissionKey(key) || isRetiredPermissionKey(key)) return { allowed: false, reason: "missing_permission" };

  // Check QTM before any privileged role shortcuts. Ordinary allow rows and
  // legacy service switches cannot grant access to a personal workspace.
  if (key === qtmPermission) {
    if (rules.services.some((s) => s.key === "qtm" && s.status !== "active")) {
      return { allowed: false, reason: "service_disabled" };
    }
    if (rules.userPermissions.some((g) => g.key === key && g.effect === "deny")) {
      return { allowed: false, reason: "denied_by_user_permission" };
    }
    if (rules.rolePermissions.some((g) => g.key === key && g.effect === "deny")) {
      return { allowed: false, reason: "denied_by_role_permission" };
    }
    if (rules.userPermissions.some((g) => g.key === key && g.effect === "allow" && g.qtmOwnerApproved === true)) {
      return { allowed: true, reason: "allowed_by_user_permission" };
    }
    return rules.bootstrapPermissions.includes(key)
      ? { allowed: true, reason: "allowed_by_bootstrap_identity" }
      : { allowed: false, reason: "missing_permission" };
  }
  const representative = key === representativeEntry || key === representativeFeatures;
  const privileged = privilegedDecision(rules.systemRole);
  // SSO and Representative Mail never follow implicit owner or role grants.
  if (privileged && !representative && key !== workspaceSignIn) return privileged;

  const direct = (effect: Grant["effect"]) => rules.userPermissions.some((g) => g.key === key && g.effect === effect);
  const role = (effect: Grant["effect"]) => rules.rolePermissions.some((g) => g.key === key && g.effect === effect);
  if (direct("deny")) return { allowed: false, reason: "denied_by_user_permission" };
  if (!representative && role("deny")) return { allowed: false, reason: "denied_by_role_permission" };
  if (direct("allow")) return { allowed: true, reason: "allowed_by_user_permission" };
  // The workspace feature defaults to on only after service entry is checked.
  if (key === representativeFeatures) return { allowed: true, reason: "allowed_by_default" };
  if (key === representativeEntry && rules.bootstrapPermissions.includes(key)) {
    return { allowed: true, reason: "allowed_by_bootstrap_identity" };
  }
  if (!representative && key !== workspaceSignIn && role("allow")) {
    return { allowed: true, reason: "allowed_by_role_permission" };
  }
  return { allowed: false, reason: "missing_permission" };
}

export function decideService(rules: AccessRules, key: string): AccessDecision {
  if (!rules.active) return { allowed: false, reason: "user_inactive" };
  if (isMailRoleManagedServiceKey(key) || isRetiredServiceKey(key)) return { allowed: false, reason: "missing_permission" };
  if (key === "qtm") return decidePermission(rules, qtmPermission);
  if (key === representativeService) return decidePermission(rules, representativeEntry);
  const privileged = privilegedDecision(rules.systemRole);
  if (privileged) return privileged;
  const direct = rules.services.find((grant) => grant.key === key);
  if (!direct) return decidePermission(rules, `service:${key}:access`);
  return direct.status === "active"
    ? { allowed: true, reason: "allowed_by_service_access" }
    : { allowed: false, reason: "service_disabled" };
}

export function decidePage(rules: AccessRules, key: string): AccessDecision {
  if (!rules.active) return { allowed: false, reason: "user_inactive" };
  if (isRetiredPageKey(key)) return { allowed: false, reason: "page_disabled" };
  const privileged = privilegedDecision(rules.systemRole);
  if (privileged) return privileged;
  const direct = rules.pages.find((grant) => grant.key === key);
  if (!direct) return decidePermission(rules, `page:${key}:view`);
  return direct.status === "active"
    ? { allowed: true, reason: "allowed_by_page_access" }
    : { allowed: false, reason: "page_disabled" };
}

export interface AccessPathData {
  status: string;
  globalStatus: string;
  systemRole: string;
  samlMailbox: string | null;
  bootstrapPermissions: readonly string[];
  rolePermissions: readonly Grant[];
  permissions: readonly Grant[];
  pageAccess: readonly { pageKey: string; status: string }[];
  serviceAccess: readonly { serviceKey: string; status: string }[];
  pageGroups?: readonly { key: string; permissionKeys: readonly string[] }[];
}

export interface AccessPathDecision {
  allowed: boolean | null;
  reason: AccessReason | "mailbox_required" | "external_authority";
  blockedBy: "account" | "service" | "page" | "permission" | "mailbox" | "external" | null;
  serviceKey?: string;
  service?: AccessDecision;
  page?: AccessDecision;
  permission?: AccessDecision;
}

/**
 * Evaluate every gate, including the grant behind a blocked page. A single
 * permission lookup answers a different question from opening a page and
 * performing an action there. Keep both results for the administrator.
 */
export function evaluateAccessPath(
  data: AccessPathData,
  input: { service?: string; page?: string; permission?: string },
): AccessPathDecision {
  const rules: AccessRules = {
    active: data.status === "active" && data.globalStatus === "active",
    systemRole: data.systemRole,
    bootstrapPermissions: data.bootstrapPermissions,
    rolePermissions: data.rolePermissions,
    userPermissions: data.permissions,
    services: data.serviceAccess.map(({ serviceKey: key, status }) => ({ key, status })),
    pages: data.pageAccess.map(({ pageKey: key, status }) => ({ key, status })),
  };
  const operation = input.permission;
  const pageKey = input.page || (operation && data.pageGroups?.find((group) => group.permissionKeys.includes(operation))?.key);
  const required = pageKey && Object.prototype.hasOwnProperty.call(pageServiceMap, pageKey) ? pageServiceMap[pageKey] : undefined;
  const serviceKey = required || input.service || (operation === representativeFeatures ? representativeService : undefined);
  const service = serviceKey ? decideService(rules, serviceKey) : undefined;
  const page = pageKey ? decidePage(rules, pageKey) : undefined;
  const permission = operation ? decidePermission(rules, operation) : undefined;
  const gates = { serviceKey, service, page, permission };

  if (!rules.active) return { ...gates, allowed: false, reason: "user_inactive", blockedBy: "account" };
  if ((serviceKey && isMailRoleManagedServiceKey(serviceKey)) || (operation && isMailRoleManagedPermissionKey(operation))) {
    return { ...gates, allowed: null, reason: "external_authority", blockedBy: "external" };
  }
  if (service && !service.allowed) return { ...gates, ...service, blockedBy: "service" };
  if (page && !page.allowed) return { ...gates, ...page, blockedBy: "page" };
  if (permission && !permission.allowed) return { ...gates, ...permission, blockedBy: "permission" };
  if (operation === workspaceSignIn && !data.samlMailbox) {
    return { ...gates, allowed: false, reason: "mailbox_required", blockedBy: "mailbox" };
  }
  const result = permission || page || service;
  return result
    ? { ...gates, ...result, blockedBy: null }
    : { ...gates, allowed: false, reason: "missing_permission", blockedBy: "permission" };
}
