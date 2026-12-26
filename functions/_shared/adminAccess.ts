import { publicUserColumns } from "./db";
import { isRetiredPageKey, isRetiredPermissionKey, isRetiredServiceKey, qtmPermission } from "./accessPolicy";
import { isQtmOwner, qtmIssuerSql } from "./qtmAccess";
import { permissionSeeds, codexAccessPermission, pageCatalog, pagePermissionGroups, serviceCatalog } from "./permissionCatalog";
import {
  assertActorCanManageTarget,
  directGrant,
  effectivePermissionKeys,
  evaluatePermission,
  hasAdminRole,
  isMailRoleManagedPermissionKey,
  isMailRoleManagedServiceKey,
  requireAdmin,
} from "./permissions";
import { ApiError, handleApi, jsonResponse } from "./responses";
import { canManageSamlAccess, samlBindingsSql, verifiedSamlMailbox } from "./samlAccess";
import { sha256Hex } from "./security";
import type { AccessSnapshot, Env, PermissionDefinition, PermissionGrant, UserRow } from "./types";
import { isUomMailSystemBootstrapUser, uomMailSystemPermissions } from "./uomMailAccess";

export type AccessEndpoint = "permissions" | "pages" | "services";
export type AccessDomain = AccessEndpoint | "saml" | "qtm";

interface AccessRow extends Omit<UserRow, "password_hash"> {
  ordinary: string;
  qtm: PermissionGrant["effect"] | null;
  qtmIssuer: string | null;
  qtmService: string | null;
  qtmRole: PermissionGrant["effect"] | null;
  signIn: PermissionGrant["effect"] | null;
  signInRole: PermissionGrant["effect"] | null;
  roles: string;
  pages: string;
  services: string;
  bindings: string;
}

// Read all decisions and version inputs in one SQLite snapshot. The sorted JSON
// columns can be compared verbatim inside the write transaction, without a
// timestamp race or a new database migration. Never return this row directly.
function accessSql(includeBindings: boolean) {
  const bindings = includeBindings
    ? `(SELECT json_group_array(json_object('mail_address',mail_address,'mail_status',mail_status,
          'can_login_mail',can_login_mail,'provider_user_id',provider_user_id,'metadata',metadata))
        FROM (${samlBindingsSql("u.id")}))`
    : "'[]'";
  return `SELECT ${publicUserColumns},
    (SELECT json_group_array(json_object('key',permission_key,'effect',effect))
       FROM (SELECT permission_key,effect FROM user_permissions WHERE user_id=u.id
             AND permission_key NOT IN ('${codexAccessPermission}', '${qtmPermission}') ORDER BY permission_key)) AS ordinary,
    (SELECT effect FROM user_permissions WHERE user_id=u.id AND permission_key='${qtmPermission}') AS qtm,
    (SELECT ${qtmIssuerSql} FROM user_permissions WHERE user_id=u.id AND permission_key='${qtmPermission}') AS qtmIssuer,
    (SELECT status FROM service_access WHERE user_id=u.id AND service_key='qtm') AS qtmService,
    (SELECT effect FROM role_permissions WHERE system_role=COALESCE(u.system_role,'user')
       AND permission_key='${qtmPermission}') AS qtmRole,
    (SELECT effect FROM user_permissions WHERE user_id=u.id AND permission_key='${codexAccessPermission}') AS signIn,
    (SELECT effect FROM role_permissions WHERE system_role=COALESCE(u.system_role,'user')
       AND permission_key='${codexAccessPermission}') AS signInRole,
    (SELECT json_group_array(json_object('key',permission_key,'effect',effect))
       FROM (SELECT permission_key,effect FROM role_permissions
             WHERE system_role=COALESCE(u.system_role,'user') AND permission_key NOT IN ('${codexAccessPermission}', '${qtmPermission}')
             ORDER BY permission_key)) AS roles,
    (SELECT json_group_array(json_object('key',page_key,'status',status))
       FROM (SELECT page_key,status FROM page_access WHERE user_id=u.id ORDER BY page_key)) AS pages,
    (SELECT json_group_array(json_object('key',service_key,'status',status))
       FROM (SELECT service_key,status FROM service_access WHERE user_id=u.id ORDER BY service_key)) AS services,
    ${bindings} AS bindings
    FROM users u WHERE u.id = ?`;
}

function grants(row: AccessRow): AccessSnapshot {
  const permissions: PermissionGrant[] = JSON.parse(row.ordinary);
  const roles: PermissionGrant[] = JSON.parse(row.roles);
  const services: AccessSnapshot["services"] = JSON.parse(row.services);
  const pages: AccessSnapshot["pages"] = JSON.parse(row.pages);
  if (row.qtm) permissions.push(...directGrant(qtmPermission, row.qtm, row.qtmIssuer));
  if (row.qtmRole) roles.push({ key: qtmPermission, effect: row.qtmRole });
  if (row.signIn) permissions.push({ key: codexAccessPermission, effect: row.signIn });
  if (row.signInRole) roles.push({ key: codexAccessPermission, effect: row.signInRole });
  return {
    userPermissions: permissions.filter(({ key }) => !isMailRoleManagedPermissionKey(key) && !isRetiredPermissionKey(key)),
    rolePermissions: roles.filter(({ key }) => !isMailRoleManagedPermissionKey(key) && !isRetiredPermissionKey(key)),
    pages: pages.filter(({ key }) => !isRetiredPageKey(key)),
    services: services.filter(({ key }) => !isMailRoleManagedServiceKey(key) && !isRetiredServiceKey(key)),
  };
}

// Changing service entry can expose existing page actions. Changing a page
// override can also reveal a grant that had no effect when it was reviewed.
// Protect both editor previews, independently of workspace sign-in.
const accessFields = ["ordinary", "roles", "pages", "services"] as const;
const fields = {
  permissions: accessFields,
  pages: accessFields,
  services: accessFields,
  qtm: ["qtm", "qtmIssuer", "qtmRole", "qtmService"],
  saml: ["signIn", "signInRole", "bindings"],
} as const;
const pathKeys = new Set([
  ...pagePermissionGroups.flatMap((group) => group.permissionKeys),
  ...serviceCatalog.map(({ key }) => `service:${key}:access`),
]);

function comparedColumns(domain: AccessDomain) {
  return ["id", "name", "email", "role", "system_role", "source", "status", "global_status", ...fields[domain]] as const;
}

export function accessRevision(row: AccessRow, domain: AccessDomain) {
  const values = comparedColumns(domain).map((field) => {
    // An unrelated API or custom grant cannot change a page or service.
    if ((domain === "pages" || domain === "services") && (field === "ordinary" || field === "roles")) {
      const permissions: PermissionGrant[] = JSON.parse(row[field]);
      return permissions.filter(({ key }) => pathKeys.has(key));
    }
    return row[field];
  });
  return sha256Hex(JSON.stringify([domain, ...values]));
}

export function accessConflict(): ApiError {
  return new ApiError("VALIDATION_ERROR", "Access or account details changed. Reload and review your changes before saving.", 409);
}

export async function readAdminAccess(db: D1Database, actor: UserRow, id: string, endpoint: AccessEndpoint) {
  const includeBindings = endpoint === "permissions";
  const [row, definitions, delegate] = await Promise.all([
    db.prepare(accessSql(includeBindings)).bind(id).first<AccessRow>(),
    includeBindings ? db.prepare("SELECT * FROM permissions ORDER BY category, key").all<PermissionDefinition>() : null,
    hasAdminRole(actor) ? null : db.prepare(accessSql(false)).bind(actor.id).first<AccessRow>(),
  ]);
  if (!row) throw new ApiError("VALIDATION_ERROR", "User not found.", 404);

  let restriction: string | null = null;
  try {
    assertActorCanManageTarget({ actor, target: row, action: "permissions" });
    if ([row.status, row.global_status].some((status) => status === "deleted" || status === "deletion_pending")) {
      restriction = "Access cannot be changed for deleted accounts or accounts pending deletion.";
    } else if (!hasAdminRole(actor)) {
      const delegated = delegate && grants(delegate);
      if (!delegated || !["admin:users:view", "admin:permissions:edit"].every((key) => evaluatePermission(actor, delegated, key).allowed)) {
        restriction = "You can view users, but permission editing requires additional access.";
      }
    }
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 403) throw error;
    restriction = error.message;
  }

  // The workspace is a built-in permission. Existing installations don't
  // need a database migration or a user-editable permission definition.
  const catalog = (definitions?.results || []).filter(({ key }) =>
    !isMailRoleManagedPermissionKey(key) && !isRetiredPermissionKey(key) && key !== qtmPermission);
  if (includeBindings) {
    const workspace = permissionSeeds.find(({ key }) => key === qtmPermission);
    if (workspace) catalog.push({ ...workspace, id: qtmPermission, created_at: "" });
  }
  return {
    actor, delegate, row, endpoint, restriction,
    snapshot: grants(row),
    definitions: catalog,
    canManageQtm: !restriction && hasAdminRole(actor) && isQtmOwner(actor),
    samlMailbox: verifiedSamlMailbox(row, JSON.parse(row.bindings)),
    canManageSaml: !restriction && canManageSamlAccess(actor),
  };
}

export type AdminAccess = Awaited<ReturnType<typeof readAdminAccess>>;

// This predicate runs in the D1 write batch. Recheck both parties, including
// role changes and any revoked delegation since the handler authenticated.
export function accessWriteGuard(state: AdminAccess, domain: AccessDomain, legacyCombined: boolean) {
  const { actor, delegate, row } = state;
  const columns = [...comparedColumns(domain), ...(legacyCombined ? fields.saml : [])];
  const target = `EXISTS (SELECT 1 FROM (${accessSql(columns.includes("bindings"))}) AS target
    WHERE ${columns.map((field) => `target.${field} IS ?`).join(" AND ")})`;
  const authority = `EXISTS (SELECT 1 FROM (${accessSql(false)}) AS actor
    WHERE actor.role=? AND actor.system_role=? AND actor.status='active' AND actor.global_status='active'
    ${domain === "qtm" ? "AND actor.email IS ?" : ""}
    ${delegate ? "AND actor.roles IS ? AND actor.ordinary IS ?" : ""})`;
  return {
    sql: `${target} AND ${authority}`,
    values: [row.id, ...columns.map((field) => row[field]), actor.id, actor.role, actor.system_role,
      ...(domain === "qtm" ? [actor.email] : []),
      ...(delegate ? [delegate.roles, delegate.ordinary] : [])],
  };
}

export async function adminAccessResponse(request: Request, state: AdminAccess) {
  const { row, endpoint, snapshot, definitions, restriction, samlMailbox, canManageSaml, canManageQtm } = state;
  const pages = snapshot.pages.map(({ key: pageKey, status }) => ({ pageKey, status }));
  const services = snapshot.services.map(({ key: serviceKey, status }) => ({ serviceKey, status }));
  const common = { userId: row.id, canManageAccess: !restriction, accessRestriction: restriction };
  if (endpoint === "pages") {
    return jsonResponse(request, { ...common, catalog: pageCatalog, pages, revision: await accessRevision(row, endpoint) });
  }
  if (endpoint === "services") {
    return jsonResponse(request, { ...common, catalog: serviceCatalog, services, revision: await accessRevision(row, endpoint) });
  }
  const revisions = await Promise.all((Object.keys(fields) as AccessDomain[]).map(async (key) => [key, await accessRevision(row, key)]));
  return jsonResponse(request, {
    ...common,
    targetIdentity: { name: row.name, email: row.email, role: row.role, updatedAt: row.updated_at },
    systemRole: row.system_role,
    status: row.status,
    globalStatus: row.global_status,
    samlMailbox: hasAdminRole(state.actor) ? samlMailbox : null,
    canManageSaml,
    permissions: snapshot.userPermissions,
    rolePermissions: snapshot.rolePermissions,
    effectivePermissions: effectivePermissionKeys(row, snapshot, definitions),
    canManageQtm,
    bootstrapPermissions: [
      ...(isUomMailSystemBootstrapUser(row) ? uomMailSystemPermissions : []),
      ...(isQtmOwner(row) ? [qtmPermission] : []),
    ],
    definitions,
    pageGroups: pagePermissionGroups,
    pageAccess: pages,
    serviceCatalog,
    serviceAccess: services,
    revisions: Object.fromEntries(revisions),
  });
}

export function getAdminAccess(endpoint: AccessEndpoint): PagesFunction<Env> {
  return ({ env, request, params }) => handleApi(request, async () => {
    const { user } = await requireAdmin(env, request);
    return adminAccessResponse(request, await readAdminAccess(env.DB, user, String(params.id || ""), endpoint));
  });
}
