import {
  accessConflict,
  accessRevision,
  accessWriteGuard,
  adminAccessResponse,
  readAdminAccess,
  type AccessDomain,
  type AccessEndpoint,
  type AdminAccess,
} from "./adminAccess";
import { qtmPermission } from "./accessPolicy";
import { pageCatalog, serviceCatalog } from "./permissionCatalog";
import { isMailRoleManagedPermissionKey, makeAuditDetails, requireAdmin } from "./permissions";
import { ApiError, handleApi, readJson } from "./responses";
import { randomId } from "./security";
import type { Env } from "./types";
import { validateAccessStatus, validatePermissionEffect } from "./validators";

const collections = {
  permissions: { field: "permission", input: "key", table: "user_permissions", column: "permission_key", value: "effect", prefix: "uperm" },
  pages: { field: "page", input: "pageKey", table: "page_access", column: "page_key", value: "status", prefix: "pageacc" },
  services: { field: "service", input: "serviceKey", table: "service_access", column: "service_key", value: "status", prefix: "svcacc" },
} as const;

interface Change {
  collection: AccessEndpoint;
  key: string;
  before: string;
  after: string;
}

function invalid(message: string): never {
  throw new ApiError("VALIDATION_ERROR", message, 400);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Expected an access settings object.");
  return value as Record<string, unknown>;
}

function parseEntries(collection: AccessEndpoint, input: unknown, known: Set<string>) {
  if (!Array.isArray(input)) invalid(`${collection} must be an array.`);
  const { input: keyField, field, value } = collections[collection];
  const entries = new Map<string, string>();
  for (const item of input) {
    const entry = object(item);
    const raw = entry[keyField];
    const key = typeof raw === "string" ? raw.trim() : "";
    if (collection === "permissions" && isMailRoleManagedPermissionKey(key)) {
      invalid("Mail runtime permissions follow Mail role assignment and cannot be set in User Center.");
    }
    if (!known.has(key)) invalid(`Unknown ${field}: ${key}`);
    if (entries.has(key)) invalid(`Duplicate ${field}: ${key}`);
    const next = entry[value];
    entries.set(key, next === "inherit" ? next : value === "effect" ? validatePermissionEffect(next) : validateAccessStatus(next));
  }
  return entries;
}

// Legacy clients replace a collection. Only remove omitted entries that the
// client could manage. Never "replace" Mail, orphaned keys or the workspace override.
function changesFor(
  collection: AccessEndpoint,
  current: Map<string, string>,
  entries: Map<string, string>,
  known: Set<string>,
  replace: boolean,
): Change[] {
  if (replace) {
    for (const key of current.keys()) {
      if (key !== qtmPermission && known.has(key) && !entries.has(key)) entries.set(key, "inherit");
    }
  }
  const changes: Change[] = [];
  for (const [key, after] of entries) {
    const before = current.get(key) || "inherit";
    if (after !== before) changes.push({ collection, key, before, after });
  }
  return changes;
}

async function parseChanges(state: AdminAccess, input: unknown) {
  const { row, snapshot, endpoint, definitions, canManageQtm } = state;
  const payload = object(input);
  if (payload.mode !== undefined && payload.mode !== "delta") invalid("Unknown access update mode.");
  const delta = payload.mode === "delta";
  // A missing mode must never reinterpret a versioned delta as a replacement.
  if (!delta && payload.expectedRevision !== undefined) invalid("Specify delta mode when sending a revision.");
  if (delta) {
    for (const key of Object.keys(collections)) {
      if (key !== endpoint && !(endpoint === "permissions" && key === "pages") && Object.hasOwn(payload, key)) {
        invalid("Review and save each access editor separately.");
      }
    }
  }
  if (payload.qtmOnly !== undefined && typeof payload.qtmOnly !== "boolean") invalid("qtmOnly must be a boolean.");
  if (payload.qtmOnly && endpoint !== "permissions") invalid("Use the permission editor to change QTM Workspace access.");
  if (payload.userId !== undefined && payload.userId !== row.id) throw accessConflict();

  const permissionKeys = new Set(definitions.map(({ key }) => key));
  const pageKeys = new Set(pageCatalog.map(({ key }) => key));
  const serviceKeys = new Set(serviceCatalog.map(({ key }) => key));
  const permissions = endpoint === "permissions" ? parseEntries("permissions", payload.permissions, permissionKeys) : new Map<string, string>();
  const pages = endpoint === "pages" || (endpoint === "permissions" && payload.pages !== undefined)
    ? parseEntries("pages", payload.pages, pageKeys) : null;
  const services = endpoint === "services" ? parseEntries("services", payload.services, serviceKeys) : null;

  // Never let legacy replace-all forms or bulk page edits modify the
  // personal workspace, even if they include its key in their request.
  const onlySignIn = permissions.has(qtmPermission);
  if (onlySignIn && !canManageQtm) throw new ApiError("FORBIDDEN", "Only the designated account can change QTM Workspace access.", 403);
  if (onlySignIn !== (payload.qtmOnly === true) || (onlySignIn && (
    !delta || permissions.size !== 1 || pages?.size || payload.userId !== row.id
  ))) invalid("Review QTM Workspace access separately and save it on its own.");

  const domain: AccessDomain = onlySignIn ? "qtm" : endpoint;
  if (delta && typeof payload.expectedRevision !== "string") invalid("An access revision is required for this change.");
  if (delta && payload.expectedRevision !== await accessRevision(row, domain)) throw accessConflict();

  const changes: Change[] = [];
  const replace = !delta && !onlySignIn;
  if (endpoint === "permissions") {
    const current = new Map(snapshot.userPermissions.map(({ key, effect }) => [key, effect]));
    changes.push(...changesFor("permissions", current, permissions, permissionKeys, replace));
  }
  if (pages && !onlySignIn) {
    const current = new Map(snapshot.pages.map(({ key, status }) => [key, status]));
    changes.push(...changesFor("pages", current, pages, pageKeys, replace));
  }
  if (services) {
    const current = new Map(snapshot.services.map(({ key, status }) => [key, status]));
    changes.push(...changesFor("services", current, services, serviceKeys, replace));
  }
  return { changes, domain };
}

async function applyChanges(db: D1Database, request: Request, state: AdminAccess, input: unknown) {
  if (state.restriction) throw new ApiError("FORBIDDEN", state.restriction, 403);
  const { changes, domain } = await parseChanges(state, input);
  if (!changes.length) return;

  const { actor, row, endpoint } = state;
  const now = new Date().toISOString();
  const auditId = randomId("audit");
  const guard = accessWriteGuard(state, domain);
  const details = makeAuditDetails({
    result: "success",
    changes: changes.map(({ collection, key, before, after }) => ({ field: `${collections[collection].field}:${key}`, before, after })),
  });

  // D1 batches are transactional. Admit one audit row only when the reviewed
  // version still matches. Every write depends on that exact row. Any SQL
  // failure rolls back the whole batch, including the audit. json_each keeps
  // even a full-catalog update within the D1 parameter and statement limits.
  const batch = [db.prepare(
    `INSERT INTO audit_logs (id,actor_user_id,target_user_id,action,resource_type,resource_id,details,ip,user_agent,created_at)
     SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${guard.sql}`,
  ).bind(auditId, actor.id, row.id, `user.${endpoint}.update`, collections[endpoint].table, row.id, details,
    request.headers.get("cf-connecting-ip"), request.headers.get("user-agent"), now, ...guard.values)];

  for (const collection of Object.keys(collections) as AccessEndpoint[]) {
    const { table, column, value, prefix } = collections[collection];
    const items = changes.filter((change) => change.collection === collection);
    const remove = items.filter(({ after }) => after === "inherit").map(({ key }) => key);
    const put = items.filter(({ after }) => after !== "inherit").map(({ key, after }) => ({ id: randomId(prefix), key, after }));
    if (remove.length) {
      batch.push(db.prepare(
        `DELETE FROM ${table} WHERE user_id=? AND ${column} IN (SELECT value FROM json_each(?))
           AND EXISTS (SELECT 1 FROM audit_logs WHERE id=?)`,
      ).bind(row.id, JSON.stringify(remove), auditId));
    }
    if (put.length) {
      const timestamp = collection === "permissions" ? "created_at" : "updated_at";
      const updated = timestamp === "updated_at";
      batch.push(db.prepare(
        `INSERT INTO ${table} (id,user_id,${column},${value},granted_by,created_at${updated ? ",updated_at" : ""})
         SELECT json_extract(value,'$.id'), ?, json_extract(value,'$.key'), json_extract(value,'$.after'), ?, ?${updated ? ",?" : ""}
           FROM json_each(?) WHERE EXISTS (SELECT 1 FROM audit_logs WHERE id=?)
         ON CONFLICT(user_id,${column}) DO UPDATE SET ${value}=excluded.${value}, granted_by=excluded.granted_by,
           ${timestamp}=excluded.${timestamp}`,
      ).bind(row.id, actor.id, now, ...(updated ? [now] : []), JSON.stringify(put), auditId));
    }
  }
  const [audit] = await db.batch(batch);
  const inserted = audit.meta?.changes ?? ("changes" in audit ? audit.changes : 0);
  if (inserted !== 1) throw accessConflict();
}

export function patchAdminAccess(endpoint: AccessEndpoint): PagesFunction<Env> {
  return ({ env, request, params }) => handleApi(request, async () => {
    const { user } = await requireAdmin(env, request);
    const id = String(params.id || "");
    const state = await readAdminAccess(env.DB, user, id, endpoint);
    await applyChanges(env.DB, request, state, await readJson(request));
    return adminAccessResponse(request, await readAdminAccess(env.DB, user, id, endpoint));
  });
}
