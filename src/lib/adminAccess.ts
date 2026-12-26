import { qtmPermission, evaluateAccessPath, hasConsoleRole, pageServiceMap, type AccessPathDecision } from "../../functions/_shared/accessPolicy";
import { getCategoryDisplay, permissionSearchText } from "./permissionDisplay";
import type { AccessStatus, CatalogEntry, PermissionDefinition, PermissionEffect, PermissionGrant } from "./types";

export type LocalEffect = PermissionEffect | "inherit";
export type LocalPageStatus = AccessStatus | "inherit";
export type PagePermissionLevel = "denied" | "read" | "manage" | "mixed";
export const codexAccessPermission = "codex.access";

export interface PageGroupDefinition {
  key: string;
  name: string;
  path: string;
  permissionKeys: string[];
}

export interface PermissionPageGroup extends PageGroupDefinition {
  permissions: PermissionDefinition[];
  readPermissions: PermissionDefinition[];
  managementPermissions: PermissionDefinition[];
}

export interface AccessSnapshot {
  canManageAccess: boolean;
  accessRestriction: string | null;
  status: string;
  globalStatus: string;
  serviceCatalog: CatalogEntry[];
  serviceAccess: Array<{ serviceKey: string; status: AccessStatus }>;
  revisions: Record<AccessEditor | "qtm" | "saml", string>;
  userId: string;
  targetIdentity: { name: string; email: string; role: string; updatedAt: string };
  systemRole: string;
  samlMailbox: string | null;
  canManageQtm: boolean;
  canManageSaml: boolean;
  permissions: PermissionGrant[];
  rolePermissions: PermissionGrant[];
  effectivePermissions: string[];
  bootstrapPermissions: string[];
  definitions: PermissionDefinition[];
  pageGroups: PageGroupDefinition[];
  pageAccess: Array<{ pageKey: string; status: AccessStatus }>;
}


export type AccessEditor = "permissions" | "services" | "pages";
export type AccessInput =
  | { domain: "permissions"; key: string; value: LocalEffect; dependency?: boolean }
  | { domain: "pages" | "services"; key: string; value: LocalPageStatus; dependency?: never };
export type AccessChange = AccessInput & { before: LocalEffect | LocalPageStatus };
export type AccessDraft = {
  permissions: Record<string, LocalEffect>;
  pages: Record<string, LocalPageStatus>;
  services: Record<string, LocalPageStatus>;
};

function isEntryGrant(key: string, services?: CatalogEntry[]) {
  const entry = /^service:([a-z0-9_-]+):access$/.exec(key);
  return Boolean(entry && (!services || entry[1] === "uom-su-mail-system" || services.some((item) => item.key === entry[1])));
}

export function buildPermissionPageGroups(definitions: PermissionDefinition[], pageGroups: PageGroupDefinition[], services?: CatalogEntry[]): PermissionPageGroup[] {
  const byKey = new Map(definitions.map((definition) => [definition.key, definition]));
  const assigned = new Set(pageGroups.flatMap((group) => group.permissionKeys));
  const groups = pageGroups.map((group) => {
    const permissions = group.permissionKeys.filter((key) => key !== qtmPermission && key !== codexAccessPermission).map((key) => byKey.get(key)).filter((item): item is PermissionDefinition => Boolean(item));
    return {
      ...group,
      permissions,
      readPermissions: permissions.filter((permission) => isReadPermission(permission.key)),
      managementPermissions: permissions.filter((permission) => !isReadPermission(permission.key)),
    };
  });
  const unassignedPermissions = definitions.filter((definition) =>
    definition.key !== qtmPermission && definition.key !== codexAccessPermission && !assigned.has(definition.key) && !isEntryGrant(definition.key, services),
  );
  const syntheticGroups = [
    {
      key: "api",
      name: "API access",
      path: "",
      permissions: unassignedPermissions.filter((permission) => permission.key.startsWith("api:")),
    },
    {
      key: "representative_mail",
      name: "Representative Mail",
      path: "",
      permissions: definitions.filter((permission) => permission.key === "service:uom-su-mail-system:access" || permission.key.startsWith("feature:uom-su-mail-system:")),
    },
  ];
  for (const synthetic of syntheticGroups) {
    if (!synthetic.permissions.length) continue;
    groups.push({
      ...synthetic,
      permissionKeys: synthetic.permissions.map((permission) => permission.key),
      readPermissions: synthetic.permissions.filter((permission) => isReadPermission(permission.key)),
      managementPermissions: synthetic.permissions.filter((permission) => !isReadPermission(permission.key)),
    });
  }
  const syntheticKeys = new Set(syntheticGroups.flatMap((group) => group.permissions.map((permission) => permission.key)));
  const additionalPermissions = unassignedPermissions.filter((permission) => !syntheticKeys.has(permission.key));
  if (additionalPermissions.length) {
    groups.push({
      key: "additional",
      name: "Additional permissions",
      path: "",
      permissionKeys: additionalPermissions.map((permission) => permission.key),
      permissions: additionalPermissions,
      readPermissions: additionalPermissions.filter((permission) => isReadPermission(permission.key)),
      managementPermissions: additionalPermissions.filter((permission) => !isReadPermission(permission.key)),
    });
  }
  return groups;
}

export function getPagePermissionLevel(group: PermissionPageGroup, effective: Set<string>, pageStatus: LocalPageStatus): PagePermissionLevel {
  if (pageStatus === "disabled" || pageStatus === "suspended") return "denied";
  const read = group.readPermissions.filter(({ key }) => effective.has(key)).length;
  const manage = group.managementPermissions.filter(({ key }) => effective.has(key)).length;
  if (manage && manage === group.managementPermissions.length && read === group.readPermissions.length) return "manage";
  if (manage || ((read > 0 || pageStatus === "active") && read < group.readPermissions.length)) return "mixed";
  if (read || pageStatus === "active") return "read";
  return "denied";
}

export function buildPermissionDraft(definitions: PermissionDefinition[], permissions: PermissionGrant[]): Record<string, LocalEffect> {
  const direct = new Map(permissions.map((grant) => [grant.key, grant.effect]));
  return Object.fromEntries(definitions.map((definition) => [definition.key, direct.get(definition.key) || "inherit"]));
}

export function buildPageDraft(pageGroups: PageGroupDefinition[], pageAccess: Array<{ pageKey: string; status: AccessStatus }>): Record<string, LocalPageStatus> {
  const direct = new Map(pageAccess.map((page) => [page.pageKey, page.status]));
  return Object.fromEntries(pageGroups.map((page) => [page.key, direct.get(page.key) || "inherit"]));
}

function isReadPermission(key: string): boolean {
  const action = key.split(":").at(-1);
  return action === "view" || action === "read" || action === "access";
}


export function initialAccess(data: AccessSnapshot): AccessDraft {
  const direct = new Map(data.serviceAccess.map((row) => [row.serviceKey, row.status]));
  return {
    permissions: buildPermissionDraft(data.definitions, data.permissions),
    pages: buildPageDraft(data.pageGroups, data.pageAccess),
    services: Object.fromEntries(data.serviceCatalog.map(({ key }) => [key, direct.get(key) ?? "inherit"])),
  };
}

export function stageChanges(data: AccessSnapshot, current: AccessChange[], inputs: AccessInput[]): AccessChange[] {
  const initial = initialAccess(data);
  const changes = new Map(current.map((change) => [change.domain + "/" + change.key, change]));
  for (const input of inputs) {
    const { domain, key, value } = input;
    const before = initial[domain][key];
    if (!Object.prototype.hasOwnProperty.call(initial[domain], key)) throw new Error("The access catalog changed. Reload before editing.");
    const id = domain + "/" + key;
    if (before === value) changes.delete(id);
    else changes.set(id, { ...input, before });
  }
  return [...changes.values()];
}

export function levelInputs(group: PermissionPageGroup, level: Exclude<PagePermissionLevel, "mixed"> | "inherit"): AccessInput[] {
  const updates: AccessInput[] = [];
  if (group.path) {
    updates.push({ domain: "pages", key: group.key, value: level === "inherit" ? "inherit" : level === "denied" ? "disabled" : "active" });
  }
  for (const { key } of group.permissions) {
    if (key === qtmPermission || key === codexAccessPermission) continue;
    const deny = level === "denied" || (level === "read" && !isReadPermission(key));
    updates.push({ domain: "permissions", key, value: level === "inherit" ? "inherit" : deny ? "deny" : "allow" });
  }
  return updates;
}

// Merge the draft with the complete snapshot, including records outside the current catalog.
export function previewAccess(data: AccessSnapshot, changes: AccessChange[]): AccessSnapshot {
  if (!changes.length) return data;
  const qtmApproved = changes.some((change) => change.domain === "permissions" && change.key === qtmPermission)
    ? data.canManageQtm
    : data.permissions.some(({ key, qtmOwnerApproved }) => key === qtmPermission && qtmOwnerApproved);
  const permissions = new Map(data.permissions.map(({ key, effect }) => [key, effect]));
  const pages = new Map(data.pageAccess.map(({ pageKey, status }) => [pageKey, status]));
  const services = new Map(data.serviceAccess.map(({ serviceKey, status }) => [serviceKey, status]));
  for (const change of changes) {
    const { key, value, domain } = change;
    if (domain === "permissions") {
      if (value === "inherit") permissions.delete(key);
      else permissions.set(key, value);
    } else {
      const direct = domain === "pages" ? pages : services;
      if (value === "inherit") direct.delete(key);
      else direct.set(key, value);
    }
  }
  return {
    ...data,
    permissions: Array.from(permissions, ([key, effect]) => ({
      key, effect,
      ...(key === qtmPermission && effect === "allow" && qtmApproved ? { qtmOwnerApproved: true } : {}),
    })),
    pageAccess: Array.from(pages, ([pageKey, status]) => ({ pageKey, status })),
    serviceAccess: Array.from(services, ([serviceKey, status]) => ({ serviceKey, status })),
  };
}

export function accessPayload(data: AccessSnapshot, editor: AccessEditor, changes: AccessChange[]) {
  const qtmOnly = changes.some((item) => item.key === qtmPermission);
  const samlOnly = changes.some((item) => item.key === codexAccessPermission);
  const expectedRevision = data.revisions[qtmOnly ? "qtm" : samlOnly ? "saml" : editor];
  if (!data.canManageAccess || !expectedRevision || !changes.length) throw new Error("Editing is unavailable. Reload and check your access.");
  if (changes.some((item) => item.domain !== editor && !(editor === "permissions" && item.domain === "pages"))) {
    throw new Error("Review the scope of these changes before saving.");
  }
  if (qtmOnly && (changes.length !== 1 || editor !== "permissions" || !data.canManageQtm)) {
    throw new Error("Only the QTM owner can change workspace access. Review this account separately.");
  }
  if (samlOnly && (changes.length !== 1 || editor !== "permissions" || !data.canManageSaml || (changes[0].value === "allow" && !data.samlMailbox))) {
    throw new Error("Review OpenAI sign-in separately and check the verified mailbox.");
  }
  const eligible = new Set(optionalDependencies(data, changes).map((key) => "service:" + key + ":access"));
  if (changes.some((change) => change.dependency && (editor !== "permissions" || !eligible.has(change.key)))) {
    throw new Error("The service dependency changed. Review these settings again.");
  }
  const base = { userId: data.userId, mode: "delta", expectedRevision };
  if (editor === "services") return { ...base, services: changes.map(({ key, value }) => ({ serviceKey: key, status: value })) };
  const pages = changes.filter(({ domain }) => domain === "pages").map(({ key, value }) => ({ pageKey: key, status: value }));
  if (editor === "pages") return { ...base, pages };
  return {
    ...base, pages, samlOnly,
    ...(qtmOnly ? { qtmOnly: true } : {}),
    ...(samlOnly ? { expectedSamlMailbox: data.samlMailbox } : {}),
    permissions: changes.filter(({ domain }) => domain === "permissions").map(({ key, value }) => ({ key, effect: value })),
  };
}

export const reasons: Record<AccessPathDecision["reason"], string> = {
  allowed_by_default: "Allowed by default", allowed_by_owner: "Owner access", allowed_by_super_admin: "Super admin access",
  allowed_by_user_permission: "Direct allow", allowed_by_role_permission: "Allowed by role",
  allowed_by_bootstrap_identity: "Allowed by designated identity", allowed_by_service_access: "Active service override",
  allowed_by_page_access: "Active page override", denied_by_user_permission: "Direct deny",
  denied_by_role_permission: "Denied by role", user_inactive: "Account inactive", service_disabled: "Service blocked",
  page_disabled: "Page blocked", missing_permission: "No matching grant", missing_page_access: "No page access",
  missing_service_access: "No service access", mailbox_required: "Verified mailbox required", external_authority: "Decided by ChemVault Mail",
};

export function resultLabel(decision: AccessPathDecision) {
  if (decision.allowed === null) return "Unknown";
  if (decision.allowed) return "Allowed";
  if (decision.blockedBy === "account") return "Blocked by account";
  if (decision.blockedBy === "service") return "Blocked by service";
  if (decision.blockedBy === "mailbox") return "Blocked by mailbox";
  if (decision.blockedBy === "page" && decision.reason === "page_disabled") return "Blocked by page";
  return "Denied";
}

// These are the route checks of this User Center, independent of whether a client
// asking for the full service + page + action path gets an affirmative decision.
export function entryNote(data: AccessSnapshot, key: string, decision: AccessPathDecision) {
  if (decision.blockedBy === "account") return "Sign-in blocked";
  if (key === "admin_services") return "Catalog only · no local page";
  if (decision.serviceKey === "chemvault_admin") {
    return hasConsoleRole(data.targetIdentity.role, data.systemRole) ? "Console entry by role" : "Console requires an admin role";
  }
  if (decision.serviceKey === "chemvault_user") return "Local entry with sign-in";
  if (decision.serviceKey) return "External entry unknown";
  return "";
}

export function serviceName(data: AccessSnapshot, key: string) {
  return data.serviceCatalog.find((item) => item.key === key)?.name ??
    (key === "uom-su-mail-system" ? "Representative Mail" : key);
}

export function describeDecision(data: AccessSnapshot, decision: AccessPathDecision): string {
  if (decision.blockedBy === "account") return data.status !== "active" ? data.status.replace(/_/g, " ") : data.globalStatus.replace(/_/g, " ");
  if (decision.blockedBy === "service" && decision.serviceKey) {
    const access = data.serviceAccess.find((s) => s.serviceKey === decision.serviceKey);
    return serviceName(data, decision.serviceKey) + " · " + (access?.status ?? reasons[decision.reason]);
  }
  return reasons[decision.reason];
}

export function affectedPages(data: AccessSnapshot, preview: AccessSnapshot) {
  return data.pageGroups.flatMap((group) => {
    const current = evaluateAccessPath(data, { page: group.key });
    const next = evaluateAccessPath(preview, { page: group.key });
    const actions = group.permissionKeys.flatMap((key) => {
      const before = evaluateAccessPath(data, { page: group.key, permission: key });
      const after = evaluateAccessPath(preview, { page: group.key, permission: key });
      return before.allowed === after.allowed ? [] : [{ key, before, after }];
    });
    if (!actions.length && current.allowed === next.allowed && current.reason === next.reason) return [];
    return [{ ...group, current, next, actions }];
  });
}

export function actionResult(data: AccessSnapshot, group: PermissionPageGroup, key: string) {
  if (group.key === "service_rules") return evaluateAccessPath(data, { service: key.split(":")[1] });
  return evaluateAccessPath(data, { page: group.path ? group.key : undefined, permission: key });
}

function groupResult(data: AccessSnapshot, group: PermissionPageGroup) {
  if (group.path) return evaluateAccessPath(data, { page: group.key });
  if (group.key === "representative_mail") return evaluateAccessPath(data, { service: "uom-su-mail-system" });
  // Multi-action groups have no single page gate. The primary result is only
  // a fallback. Filtering and counts use the full set of action decisions.
  return actionResult(data, group, group.permissions[0].key);
}

/** Configuration and effective access intentionally have different sources. An active page
 * can still be blocked by a service, and a stored rule can be superseded by a role. */
export function permissionRows(access: AccessSnapshot, preview: AccessSnapshot, changes: AccessChange[]) {
  const groups = buildPermissionPageGroups(access.definitions, access.pageGroups, access.serviceCatalog);
  const entries = access.definitions.filter(({ key }) =>
    key !== qtmPermission && key !== "service:uom-su-mail-system:access" && isEntryGrant(key, access.serviceCatalog),
  );
  if (entries.length) {
    groups.push({
      key: "service_rules", name: "Service entry grants", permissions: entries, readPermissions: entries,
      permissionKeys: entries.map((definition) => definition.key), managementPermissions: [], path: "",
    });
  }
  const draft = initialAccess(preview);
  // Display the configured level independently of a temporary account suspension.
  const active = { ...preview, status: "active", globalStatus: "active" };
  const allowed = new Set(preview.definitions.filter(({ key }) =>
    evaluateAccessPath(active, { permission: key }).permission?.allowed).map(({ key }) => key));
  return groups.map((group) => {
    const current = groupResult(access, group);
    const outcome = groupResult(preview, group);
    const service = outcome.serviceKey && serviceName(access, outcome.serviceKey);
    const category = group.path ? service || "Other pages" : group.key === "service_rules" ? "Service grants" : "Other permissions";
    const changed = changes.some((change) => change.domain === "pages" ? change.key === group.key : group.permissionKeys.includes(change.key)) ||
      current.allowed !== outcome.allowed || current.reason !== outcome.reason;
    const level = getPagePermissionLevel(group, allowed, draft.pages[group.key] ?? "inherit");
    const actions = group.permissions.map((definition) => {
      const key = definition.key;
      const decision = actionResult(preview, group, key);
      const grant = evaluateAccessPath(preview, { permission: key }).permission!;
      const saved = actionResult(access, group, key);
      const modified = changes.some((item) => item.domain === "permissions" && item.key === key) ||
        decision.allowed !== saved.allowed || decision.reason !== saved.reason;
      return { definition, decision, grant, saved, changed: modified, search: [permissionSearchText(definition),
        getCategoryDisplay(definition.category).label, definition.category, draft.permissions[key], reasons[grant.reason],
        resultLabel(decision), describeDecision(preview, decision)].join(" ").toLowerCase() };
    });
    const primarySearch = [group.name, group.key, group.path, category, level,
      ...(group.path ? [resultLabel(outcome), describeDecision(preview, outcome), entryNote(preview, group.key, outcome)] : [])
    ].join(" ").toLowerCase();
    const search = [primarySearch, ...actions.map((action) => action.search)].join(" ");
    return { ...group, group, search, primarySearch, category, current, outcome, level, actions,
      changed: changed || actions.some((item) => item.changed), nestedResults: group.path ? undefined : actions };
  });
}

export function optionalDependencies(data: AccessSnapshot, changes: AccessChange[]) {
  const services = new Set<string>();
  for (const change of changes) {
    if (change.dependency || (change.value !== "allow" && change.value !== "active")) continue;
    const page = change.domain === "pages" ? change.key : data.pageGroups.find((p) => p.permissionKeys.includes(change.key))?.key;
    const service = page && pageServiceMap[page];
    if (!service || service === "chemvault_admin" || service === "chemvault_main_admin") continue;
    const grant = "service:" + service + ":access";
    if (!data.definitions.some(({ key }) => key === grant) ||
        changes.some((c) => c.key === grant && !c.dependency)) continue;
    const result = evaluateAccessPath(data, { service });
    if (result.reason === "missing_permission") services.add(service);
  }
  return [...services];
}
