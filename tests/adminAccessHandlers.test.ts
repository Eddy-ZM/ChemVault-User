import * as qtmAccess from "../functions/_shared/qtmAccess";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateAccessPath } from "../functions/_shared/accessPolicy";
import type { AccessDomain, AccessEndpoint } from "../functions/_shared/adminAccess";
import { createSession } from "../functions/_shared/auth";
import { getUserById } from "../functions/_shared/db";
import { createUserSystemHandoffToken, qtmAudience } from "../functions/_shared/handoff";
import { onRequestGet as verifyHandoff } from "../functions/api/auth/handoff/verify";
import { onRequestGet as checkQtm } from "../functions/api/auth/handoff/qtm-status";
import { onRequestGet as listServices } from "../functions/api/user/services";
import { pagePermissionGroups, serviceCatalog } from "../functions/_shared/permissionCatalog";
import type { Env } from "../functions/_shared/types";
import * as pages from "../functions/api/admin/users/[id]/pages";
import * as permissions from "../functions/api/admin/users/[id]/permissions";
import * as services from "../functions/api/admin/users/[id]/services";
import {
  accessPayload, buildPermissionPageGroups, initialAccess, levelInputs, optionalDependencies,
  previewAccess, stageChanges, type AccessSnapshot as AccessResponse,
} from "../src/lib/adminAccess";
import { createAdminDatabase } from "./helpers/adminDatabase";

const handlers = { pages, permissions, services };
const mailbox = "fixture-access@chemvault.science";
const origin = "https://local.test/api/admin/users/";
let db: ReturnType<typeof createAdminDatabase>;
let env: Env;
let cookie: string;

beforeEach(async () => {
  db = createAdminDatabase();
  env = { DB: db, JWT_SECRET: crypto.randomUUID() };
  await db.exec(`
    INSERT INTO users (id,email,password_hash,name,system_role,created_at,updated_at) VALUES
      ('operator','operator@example.test','','Operator','admin','2026','2026'),
      ('target','member@example.test','','Member','user','2026','2026');
    INSERT INTO mail_accounts (id,user_id,mail_address,created_at,updated_at)
      VALUES ('m','target','${mailbox}','2026','2026');
    INSERT INTO external_identities (id,user_id,provider,provider_user_id,provider_email,metadata,created_at,updated_at)
      VALUES ('i','target','chemvault_mail','fixture-id','${mailbox}','{"source":"mail_password_binding"}','2026','2026');
    INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at) VALUES
      ('read','target','api:read','allow','2026'),
      ('write','target','api:write','deny','2026'),
      ('view','target','page:dashboard:view','allow','2026'),
      ('old','target','legacy:custom','allow','2026'),
      ('mail','target','mail:send','deny','2026');
    INSERT INTO page_access (id,user_id,page_key,status,created_at,updated_at) VALUES
      ('dashboard','target','dashboard','active','2026','2026'),
      ('profile','target','profile','suspended','2026','2026'),
      ('unknown','target','retired','disabled','2026','2026');
    INSERT INTO service_access (id,user_id,service_key,status,created_at,updated_at) VALUES
      ('user','target','chemvault_user','disabled','2026','2026'),
      ('docs','target','chemvault_docs','suspended','2026','2026'),
      ('hidden','target','chemvault_mail','active','2026','2026');
  `);
  const auth = await createSession({ env, request: new Request(origin), userId: "operator" });
  cookie = `chemvault_session=${auth.token}`;
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

async function call(endpoint: AccessEndpoint, body?: unknown, id = "target") {
  const request = new Request(`${origin}${id}/${endpoint}`, {
    method: body === undefined ? "GET" : "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const route = handlers[endpoint];
  const handler = body === undefined ? route.onRequestGet : route.onRequestPatch;
  return await handler({ env, request, params: { id } } as never) as Response;
}

async function read() {
  const response = await call("permissions");
  expect(response.status).toBe(200);
  return response.json<AccessResponse>();
}

async function save(data: AccessResponse, domain: AccessDomain, entries: Record<string, unknown>) {
  const samlOnly = domain === "saml";
  const qtmOnly = domain === "qtm";
  return call(qtmOnly || samlOnly ? "permissions" : domain, {
    mode: "delta", userId: data.userId, expectedRevision: data.revisions[domain],
    ...(samlOnly && { samlOnly, expectedSamlMailbox: data.samlMailbox, pages: [] }),
    ...(qtmOnly && { qtmOnly, pages: [] }),
    ...entries,
  }, data.userId);
}

function saveQtm(data: AccessResponse, effect: string) {
  return save(data, "qtm", { permissions: [{ key: "service:qtm:access", effect }] });
}

function designateOperator() {
  vi.spyOn(qtmAccess, "isQtmOwner").mockImplementation(({ id, email }) => id === "operator" && email === "operator@example.test");
  vi.spyOn(qtmAccess, "isQtmOwnerId").mockImplementation((id) => id === "operator");
}

async function qtmClient(userId: string) {
  const user = await getUserById(db, userId);
  const session = await createSession({ env, request: new Request(origin), userId });
  const token = await createUserSystemHandoffToken(env, user!, qtmAudience, "a".repeat(43), session.sessionId);
  const get = async (handler: PagesFunction<Env>, path: string, headers: HeadersInit) => {
    const request = new Request("https://local.test/api/" + path, { headers });
    return await handler({ env, request } as never) as Response;
  };
  return {
    verify: () => get(verifyHandoff, "auth/handoff/verify?audience=" + qtmAudience, { authorization: "Bearer " + token }),
    status: (proof: string) => get(checkQtm, "auth/handoff/qtm-status", { authorization: "Bearer " + proof }),
    connected: async () => {
      const result = await get(listServices, "user/services", { cookie: "chemvault_session=" + session.token });
      expect(result.status).toBe(200);
      expect(result.headers.get("cache-control")).toContain("no-store");
      return (await result.json<{ services: { service: string }[] }>()).services.some(({ service }) => service === "qtm");
    },
  };
}

function signIn(data: AccessResponse, effect: string) {
  return save(data, "saml", { permissions: [{ key: "codex.access", effect }] });
}

async function stored() {
  const query = async (table: string) => (await db.prepare(`SELECT * FROM ${table} WHERE user_id='target' ORDER BY id`).all()).results;
  return { permissions: await query("user_permissions"), pages: await query("page_access"), services: await query("service_access") };
}

function auditCount() {
  return db.prepare("SELECT COUNT(*) AS count FROM audit_logs").first<number>("count");
}

describe("admin access snapshot and writes", () => {
  it("keeps Lab's previous connection status until its own row exists", async () => {
    const request = new Request("https://local.test/api/user/services", { headers: { cookie } });
    const connections = async () => {
      const response = await listServices({ env, request } as never) as Response;
      expect(response.status).toBe(200);
      const { services } = await response.json<{ services: { service: string }[] }>();
      return services.filter(({ service }) => ["lab", "extract", "app"].includes(service));
    };
    await db.exec("INSERT INTO connected_services VALUES ('old','operator','extract','not_connected','2025')");
    expect(await connections()).toMatchObject([{ service: "lab", name: "ChemVault Lab", status: "not_connected", connectedAt: "2025" }]);
    await db.exec("INSERT INTO connected_services VALUES ('current','operator','lab','active','2026')");
    expect(await connections()).toMatchObject([{ service: "lab", status: "active", connectedAt: "2026" }]);
  });

  it("hides retired grants from the editor and rejects new assignments even with historical definitions", async () => {
    await db.exec(`
      INSERT INTO service_access (id,user_id,service_key,status,created_at,updated_at)
        VALUES ('app','target','chemvault_app','active','2026','2026');
      INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at)
        VALUES ('oldperm','target','service:chemvault_extract:access','allow','2026');
      INSERT INTO page_access (id,user_id,page_key,status,created_at,updated_at)
        VALUES ('extract','target','extract','active','2026','2026');
    `);
    const data = await read();
    expect(JSON.stringify(data)).not.toMatch(/chemvault_app|chemvault_extract|\bextract\b/);
    expect((await save(data, "permissions", { permissions: [{ key: "service:chemvault_app:access", effect: "allow" }] })).status).toBe(400);
    expect((await save(data, "services", { services: [{ serviceKey: "chemvault_extract", status: "active" }] })).status).toBe(400);
    expect((await save(data, "pages", { pages: [{ pageKey: "extract", status: "active" }] })).status).toBe(400);
  });

  it("returns authoritative gates from one target, with no provider metadata or hidden Mail records", async () => {
    const data = await read();
    expect(data).toMatchObject({
      userId: "target", status: "active", globalStatus: "active", canManageAccess: true, canManageSaml: true, canManageQtm: false,
      samlMailbox: mailbox, serviceCatalog, pageGroups: pagePermissionGroups,
    });
    expect(JSON.stringify(data)).not.toMatch(/provider_user_id|mail_password_binding|fixture-id|password_hash|mail:send|chemvault_mail/);
    expect(evaluateAccessPath(data, { page: "dashboard" })).toMatchObject({
      allowed: false, blockedBy: "service", page: { allowed: true }, service: { reason: "service_disabled" },
    });
    expect(evaluateAccessPath(data, { page: "profile" }).page?.reason).toBe("page_disabled");
    await db.exec("UPDATE users SET global_status='suspended' WHERE id='target'");
    const inactive = await read();
    expect(inactive.effectivePermissions).toEqual([]);
    expect(evaluateAccessPath(inactive, { page: "dashboard" }).blockedBy).toBe("account");
    expect((await call("permissions", undefined, "missing")).status).toBe(404);
  });

  it("round-trips the editor's grouped preview, explicit dependencies and separate drafts through the handlers", async () => {
    const data = await read();
    const groups = buildPermissionPageGroups(data.definitions, data.pageGroups);
    const file = groups.find(({ key }) => key === "file")!;
    const groupChanges = stageChanges(data, [], levelInputs(file, "read"));
    expect(optionalDependencies(data, groupChanges)).toEqual(["chemvault_file"]);
    expect(evaluateAccessPath(previewAccess(data, groupChanges), { page: "file" }).blockedBy).toBe("service");
    const confirmed = stageChanges(data, groupChanges, [{
      domain: "permissions", key: "service:chemvault_file:access", value: "allow", dependency: true,
    }]);
    const preview = previewAccess(data, confirmed);
    expect(evaluateAccessPath(preview, { page: "file", permission: "file:read" }).allowed).toBe(true);
    expect(evaluateAccessPath(preview, { page: "file", permission: "file:admin" }).allowed).toBe(false);
    const payload = accessPayload(data, "permissions", confirmed);
    expect(await auditCount()).toBe(0);
    expect((await call("permissions", payload)).status).toBe(200);
    const saved = await read();
    expect(initialAccess(saved)).toEqual(initialAccess(preview));
    expect(saved.permissions).toContainEqual({ key: "legacy:custom", effect: "allow" });
    expect(saved.permissions.some(({ key }) => key === "codex.access")).toBe(false);

    const workspace = stageChanges(saved, [], [{ domain: "permissions", key: "service:qtm:access", value: "allow" }]);
    expect(() => accessPayload(saved, "permissions", workspace)).toThrow(/separately/);
    const access = stageChanges(saved, [], [{ domain: "permissions", key: "codex.access", value: "allow" }]);
    expect((await call("permissions", accessPayload(saved, "permissions", access))).status).toBe(200);
    const inherited = stageChanges(saved, [], [{ domain: "pages", key: "file", value: "inherit" }]);
    expect((await call("pages", accessPayload(saved, "pages", inherited))).status).toBe(200);
    const reviewed = await read();
    const suspend = stageChanges(reviewed, [], [{ domain: "services", key: "chemvault_file", value: "suspended" }]);
    expect((await call("services", accessPayload(reviewed, "services", suspend))).status).toBe(200);
    const refreshed = await read();
    expect(initialAccess(refreshed).pages.file).toBe("inherit");
    expect(evaluateAccessPath(refreshed, { page: "file" }).blockedBy).toBe("service");
    expect(evaluateAccessPath(refreshed, { permission: "codex.access" }).allowed).toBe(true);
  });

  it("saves only a filtered change, preserves stored metadata, and removes individual overrides on inheritance", async () => {
    const data = await read();
    const before = await stored();
    const patch = { permissions: [{ key: "api:write", effect: "allow" }], pages: [] };
    expect((await save(data, "permissions", patch)).status).toBe(200);
    const after = await stored();
    expect(after.pages).toEqual(before.pages);
    expect(after.services).toEqual(before.services);
    expect(after.permissions.filter((row) => row.id !== "write")).toEqual(before.permissions.filter((row) => row.id !== "write"));
    expect(after.permissions.find((row) => row.id === "write")).toMatchObject({ effect: "allow", granted_by: "operator" });
    const log = await db.prepare("SELECT actor_user_id,target_user_id,details FROM audit_logs").first<{ details: string }>();
    expect(log).toMatchObject({ actor_user_id: "operator", target_user_id: "target" });
    expect(JSON.parse(log!.details)).toEqual({ result: "success", changes: [{ field: "permission:api:write", before: "deny", after: "allow" }] });
    expect((await save(await read(), "permissions", patch)).status).toBe(200);
    expect(await auditCount()).toBe(1);
    expect((await save(await read(), "permissions", {
      permissions: [{ key: "api:write", effect: "inherit" }], pages: [{ pageKey: "profile", status: "inherit" }],
    })).status).toBe(200);
    expect((await save(await read(), "services", { services: [{ serviceKey: "chemvault_user", status: "inherit" }] })).status).toBe(200);
    const inherited = await stored();
    expect(inherited.permissions.map((row) => row.id)).not.toContain("write");
    expect(inherited.pages.map((row) => row.id)).toEqual(["dashboard", "unknown"]);
    expect(inherited.services.map((row) => row.id)).toEqual(["docs", "hidden"]);
    expect(evaluateAccessPath(await read(), { page: "dashboard" }).service?.reason).toBe("missing_permission");
  });

  it("allows independent QTM overrides, ordinary grants, pages and services to save without overwriting each other", async () => {
    const initial = await read();
    const old = await stored();
    await db.exec("INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at) VALUES ('other','target','service:qtm:access','allow','2026')");
    expect((await stored()).permissions.filter((row) => row.permission_key !== "service:qtm:access")).toEqual(old.permissions);
    expect((await save(initial, "permissions", { permissions: [{ key: "api:read", effect: "deny" }], pages: [] })).status).toBe(200);
    expect((await save(initial, "pages", { pages: [{ pageKey: "docs", status: "active" }] })).status).toBe(200);
    const services = { services: [{ serviceKey: "chemvault_docs", status: "active" }] };
    // The new Docs page makes opening its service a different decision.
    expect((await save(initial, "services", services)).status).toBe(409);
    expect((await save(await read(), "services", services)).status).toBe(200);
    const current = await read();
    expect(current.effectivePermissions).not.toContain("service:qtm:access");
    expect(current.effectivePermissions).not.toContain("api:read");
    expect(evaluateAccessPath(current, { page: "docs" }).allowed).toBe(true);
    expect((await saveQtm(current, "deny")).status).toBe(403);
    const final = await read();
    expect(final.permissions.some(({ key }) => key === "service:qtm:access")).toBe(false);
    expect((await stored()).permissions).toContainEqual(expect.objectContaining({ id: "other", effect: "allow" }));

    expect(final.pageAccess).toEqual(current.pageAccess);
    expect(final.serviceAccess).toEqual(current.serviceAccess);
  });

  it("allows independent SSO, ordinary grants, pages and services to save without overwriting each other", async () => {
    const initial = await read();
    const old = await stored();
    expect((await signIn(initial, "allow")).status).toBe(200);
    expect((await stored()).permissions.filter((row) => row.permission_key !== "codex.access")).toEqual(old.permissions);
    expect((await save(initial, "permissions", { permissions: [{ key: "api:read", effect: "deny" }], pages: [] })).status).toBe(200);
    expect((await save(initial, "pages", { pages: [{ pageKey: "docs", status: "active" }] })).status).toBe(200);
    const services = { services: [{ serviceKey: "chemvault_docs", status: "active" }] };
    // The new Docs page makes opening its service a different decision.
    expect((await save(initial, "services", services)).status).toBe(409);
    expect((await save(await read(), "services", services)).status).toBe(200);
    const current = await read();
    expect(current.effectivePermissions).toContain("codex.access");
    expect(current.effectivePermissions).not.toContain("api:read");
    expect(evaluateAccessPath(current, { page: "docs" }).allowed).toBe(true);
    expect((await signIn(initial, "deny")).status).toBe(409);
    expect((await signIn(current, "inherit")).status).toBe(200);
    const final = await read();
    expect(final.permissions.some(({ key }) => key === "codex.access")).toBe(false);
    expect(final.pageAccess).toEqual(current.pageAccess);
    expect(final.serviceAccess).toEqual(current.serviceAccess);
  });

  it("keeps legacy whole-set behavior for editable entries, preserving hidden and separate rules", async () => {
    await db.exec("INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at) VALUES ('other','target','service:qtm:access','allow','2026')");
    expect((await signIn(await read(), "allow")).status).toBe(200);
    expect((await call("permissions", { permissions: [{ key: "api:read", effect: "allow" }] })).status).toBe(200);
    expect((await stored()).pages).toHaveLength(3);
    expect((await call("permissions", { permissions: [], pages: [{ pageKey: "dashboard", status: "suspended" }] })).status).toBe(200);
    const after = await stored();
    expect(after.permissions.map((row) => row.permission_key).sort()).toEqual(["codex.access", "legacy:custom", "mail:send", "service:qtm:access"]);
    expect(after.pages.map((row) => row.page_key)).toEqual(["dashboard", "retired"]);
    const pg = await call("pages", { pages: [{ pageKey: "profile", status: "active" }] });
    expect(await pg.json()).toMatchObject({ userId: "target", catalog: expect.any(Array), pages: expect.any(Array) });
    const svc = await call("services", { services: [] });
    expect(await svc.json()).toMatchObject({ userId: "target", catalog: serviceCatalog, services: [] });
    expect((await stored()).services).toEqual([expect.objectContaining({ id: "hidden" })]);
    expect((await stored()).pages.map((row) => row.page_key).sort()).toEqual(["profile", "retired"]);
  });

  it("permits only the designated admin to suspend and restore their own workspace independently", async () => {
    const mine = () => call("permissions", undefined, "operator").then((result) => result.json<AccessResponse>());
    const outsider = await mine();
    expect(outsider.canManageQtm).toBe(false);
    expect((await saveQtm(outsider, "allow")).status).toBe(403);
    designateOperator();
    const initial = await mine();
    const permission = "service:qtm:access";
    expect(initial.canManageQtm).toBe(true);
    expect(evaluateAccessPath(initial, { permission }).allowed).toBe(true);
    expect((await read()).canManageQtm).toBe(true);
    expect((await call("permissions", { permissions: [{ key: permission, effect: "deny" }] }, "operator")).status).toBe(400);
    for (const key of ["api:read", "codex.access"]) {
      expect((await save(initial, "qtm", { permissions: [{ key: permission, effect: "deny" }, { key, effect: "deny" }] })).status).toBe(400);
    }
    expect((await save(initial, "qtm", { permissions: [{ key: permission, effect: "deny" }], pages: [{ pageKey: "file", status: "disabled" }] })).status).toBe(400);
    const changes = stageChanges(initial, [], [{ domain: "permissions", key: permission, value: "deny" }]);
    expect((await call("permissions", accessPayload(initial, "permissions", changes), "operator")).status).toBe(200);
    const suspended = await mine();
    expect(suspended.canManageQtm).toBe(true);
    expect(suspended.effectivePermissions).not.toContain(permission);
    expect(evaluateAccessPath(suspended, { permission }).allowed).toBe(false);
    expect((await saveQtm(initial, "allow")).status).toBe(409);
    expect((await saveQtm(suspended, "allow")).status).toBe(200);
    const restored = await mine();
    expect(evaluateAccessPath(restored, { permission }).allowed).toBe(true);
    expect(restored.effectivePermissions).toContain(permission);
    expect((await saveQtm(restored, "inherit")).status).toBe(200);
    expect((await mine()).permissions.some((rule) => rule.key === permission)).toBe(false);
    expect(await auditCount()).toBe(3);
  });

  it("opens only the owner-approved account and rechecks the same subject, live grant and session", async () => {
    designateOperator();
    const key = "service:qtm:access";
    await db.exec(`
      INSERT INTO users (id,email,password_hash,name,system_role,created_at,updated_at) VALUES
        ('peer','peer@example.test','','Peer','user','2026','2026');
      INSERT INTO role_permissions (id,system_role,permission_key,effect,created_at) VALUES ('legacy','user','${key}','allow','2026');
      INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at,granted_by) VALUES
        ('old-allow','target','${key}','allow','2026','operator'), ('qtmv2_wrong','peer','${key}','allow','2026','target');
      INSERT INTO service_access (id,user_id,service_key,status,created_at,updated_at) VALUES
        ('legacy','target','qtm','active','2026','2026');
    `);
    const member = await qtmClient("target");
    const peer = await qtmClient("peer");
    const initial = await read();
    expect(await member.connected()).toBe(false);
    expect((await member.verify()).status).toBe(403);
    expect(evaluateAccessPath(initial, { permission: key }).allowed).toBe(false);
    const changes = stageChanges(initial, [], [{ domain: "permissions", key, value: "allow" }]);
    expect(evaluateAccessPath(previewAccess(initial, changes), { permission: key }).allowed).toBe(true);
    expect((await call("permissions", accessPayload(initial, "permissions", changes))).status).toBe(200);
    const granted = await read();
    expect(granted.effectivePermissions).toContain(key);
    expect(await member.connected()).toBe(true);
    expect(await peer.connected()).toBe(false);
    expect((await peer.verify()).status).toBe(403);
    const verified = await member.verify();
    expect(verified.status).toBe(200);
    const { access, user } = await verified.json<{ access: { proof: string }; user: { id: string } }>();
    expect(user).toEqual({ id: "target" });
    expect(await (await member.status(access.proof)).json()).toEqual({ subject: user.id, allowed: true });
    expect((await saveQtm(initial, "deny")).status).toBe(409);
    await db.exec("UPDATE role_permissions SET effect='deny' WHERE id='legacy'");
    expect((await member.status(access.proof)).status).toBe(403);
    expect((await saveQtm(await read(), "allow")).status).toBe(400);
    await db.exec("UPDATE role_permissions SET effect='allow' WHERE id='legacy'; UPDATE service_access SET status='suspended' WHERE id='legacy'");
    expect((await member.status(access.proof)).status).toBe(403);
    expect((await saveQtm(granted, "deny")).status).toBe(409);
    await db.exec("UPDATE service_access SET status='active' WHERE id='legacy'; UPDATE users SET global_status='disabled' WHERE id='target'");
    expect((await member.status(access.proof)).status).toBe(403);
    await db.exec("UPDATE users SET global_status='active' WHERE id='target'");
    expect((await saveQtm(await read(), "deny")).status).toBe(200);
    expect((await member.status(access.proof)).status).toBe(403);
    expect(await member.connected()).toBe(false);
    expect((await saveQtm(await read(), "allow")).status).toBe(200);
    expect((await member.verify()).status).toBe(200);
    await db.exec("DELETE FROM sessions WHERE user_id='target'");
    expect((await member.status(access.proof)).status).toBe(403);
    expect((await member.verify()).status).toBe(403);
    expect((await saveQtm(await read(), "inherit")).status).toBe(200);
    expect((await read()).effectivePermissions).not.toContain(key);
    expect(await auditCount()).toBe(4);
  });

  it("does not accept a forged QTM grant from an unrelated owner, even for their own account", async () => {
    await db.exec("UPDATE users SET system_role='owner' WHERE id='operator'");
    const mine = await (await call("permissions", undefined, "operator")).json<AccessResponse>();
    expect(mine.canManageQtm).toBe(false);
    expect((await save(mine, "qtm", {
      permissions: [{ key: "service:qtm:access", effect: "allow", qtmOwnerApproved: true }],
    })).status).toBe(403);
    expect((await saveQtm(await read(), "allow")).status).toBe(403);
    expect(await auditCount()).toBe(0);
  });

  it("supports explicit legacy combined SSO updates and rejects stale sign-in echoes", async () => {
    const initial = await read();
    const signInEntry = { key: "codex.access", effect: "allow" };
    const ordinary = { key: "api:read", effect: "allow" };
    const pages = [{ pageKey: "dashboard", status: "active" }];
    const combined = { permissions: [ordinary, signInEntry], pages };
    expect((await call("permissions", { ...combined, expectedSamlMailbox: initial.samlMailbox })).status).toBe(200);
    expect((await read()).effectivePermissions).toContain("codex.access");
    const storedBefore = await stored();
    expect((await call("permissions", { permissions: [ordinary, { key: "codex.access", effect: "deny" }], pages })).status).toBe(400);
    expect(await stored()).toEqual(storedBefore);
    expect((await call("permissions", { permissions: [{ key: "codex.access", effect: "inherit" }], pages: [] })).status).toBe(200);
    const after = await stored();
    expect(after.pages).toEqual(storedBefore.pages);
    expect(after.permissions).toEqual(storedBefore.permissions.filter((row) => row.permission_key !== "codex.access"));
  });

  it("keeps role denies authoritative in the permission summary too", async () => {
    await db.exec(`INSERT INTO role_permissions (id,system_role,permission_key,effect,created_at)
                   VALUES('role-deny','user','api:read','deny','2026')`);
    const data = await read();
    expect(data.effectivePermissions).not.toContain("api:read");
    expect(evaluateAccessPath(data, { permission: "api:read" }).reason).toBe("denied_by_role_permission");
  });

  it("rejects malformed, duplicate, mismatched and mixed SSO changes without partial writes", async () => {
    const before = await stored();
    const data = await read();
    const item = { pageKey: "dashboard", status: "disabled" };
    for (const invalid of [null, { pages: [null] }, { pages: [item, item] }, { pages: [{ pageKey: "unknown", status: "active" }] },
      { mode: "delta", pages: [item] }, { mode: "typo", pages: [item] }]) {
      expect((await call("pages", invalid)).status).toBe(400);
    }
    expect((await save(data, "pages", { userId: "operator", pages: [item] })).status).toBe(409);
    expect((await call("pages", { expectedRevision: data.revisions.pages, pages: [item] })).status).toBe(400);
    expect((await save(data, "pages", { pages: [item], services: [] })).status).toBe(400);
    expect((await save(data, "permissions", {
      permissions: [{ key: "codex.access", effect: "allow" }, { key: "api:read", effect: "deny" }], pages: [item],
    })).status).toBe(400);
    expect((await call("permissions", { permissions: [{ key: "mail:send", effect: "allow" }], pages: [] })).status).toBe(400);
    expect((await call("services", { services: [{ serviceKey: "chemvault_mail", status: "active" }] })).status).toBe(400);
    expect(await stored()).toEqual(before);
    expect(await auditCount()).toBe(0);
  });

  it("denies protected targets, lifecycle locks, and delegated viewers while keeping account-admin compatibility", async () => {
    for (const role of ["super_admin", "owner"]) {
      await db.prepare("UPDATE users SET system_role=? WHERE id='target'").bind(role).run();
      expect(await read()).toMatchObject({ canManageAccess: false, canManageSaml: false });
      expect((await call("permissions", { permissions: [], pages: [] })).status).toBe(403);
    }
    await db.exec("UPDATE users SET system_role='user',global_status='deletion_pending' WHERE id='target'");
    expect((await call("services", { services: [] })).status).toBe(403);
    await db.exec(`UPDATE users SET system_role='user',global_status='active';
      INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at)
      VALUES('operator-view','operator','admin:users:view','allow','2026')`);
    expect((await call("pages", { pages: [] })).status).toBe(403);
    await db.exec(`INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at)
      VALUES('operator-edit','operator','admin:permissions:edit','allow','2026')`);
    const delegated = await read();
    expect(delegated).toMatchObject({ canManageAccess: true, canManageSaml: false, samlMailbox: null });
    expect((await saveQtm(delegated, "allow")).status).toBe(403);
    expect((await signIn(delegated, "allow")).status).toBe(403);
    expect((await save(delegated, "pages", { pages: [{ pageKey: "file", status: "active" }] })).status).toBe(200);
    await db.exec("UPDATE users SET role='admin' WHERE id='operator'");
    expect((await signIn(await read(), "allow")).status).toBe(200);
  });

  it.each([
    ["pages", "UPDATE service_access SET status='active' WHERE id='user'"],
    ["services", "UPDATE page_access SET status='disabled' WHERE id='dashboard'"],
    ["pages", "UPDATE user_permissions SET effect='deny' WHERE id='view'"],
    ["services", "INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at) VALUES('edit','target','page:profile:edit','allow','2026')"],
  ] as const)("rejects a %s change after another rule affected the preview", async (endpoint, update) => {
    const data = await read();
    await db.exec(update);
    const before = await stored();
    const patch = endpoint === "pages"
      ? { pages: [{ pageKey: "dashboard", status: "inherit" }] }
      : { services: [{ serviceKey: "chemvault_user", status: "active" }] };
    expect((await save(data, endpoint, patch)).status).toBe(409);
    expect(await stored()).toEqual(before);
    expect(await auditCount()).toBe(0);
    expect((await save(await read(), endpoint, patch)).status).toBe(200);
  });

  it.each(["operator", "target"])("rechecks the workspace owner identity when changing %s inside the transaction", async (id) => {
    designateOperator();
    const data = await (await call("permissions", undefined, id)).json<AccessResponse>();
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      await db.exec("UPDATE users SET email='other@example.test' WHERE id='operator'");
      return batch(statements);
    });
    expect((await saveQtm(data, "deny")).status).toBe(409);
    expect(await auditCount()).toBe(0);
  });

  it("keeps SSO revisions independent from normal account grants and role permissions", async () => {
    const data = await read();
    await db.exec(`UPDATE user_permissions SET effect='deny' WHERE id='view';
                   UPDATE role_permissions SET effect='deny' WHERE system_role='user' AND permission_key='page:dashboard:view'`);
    expect((await signIn(data, "allow")).status).toBe(200);
    const changed = await read();
    await db.exec(`INSERT INTO role_permissions (id,system_role,permission_key,effect,created_at)
                   VALUES('block-sign-in','user','codex.access','deny','2026')`);
    expect((await signIn(changed, "deny")).status).toBe(409);
    expect((await save(changed, "permissions", { permissions: [{ key: "api:read", effect: "deny" }], pages: [] })).status).toBe(200);
    const latest = await read();
    expect(latest.effectivePermissions).not.toContain("codex.access");
    expect(latest.permissions).toContainEqual({ key: "codex.access", effect: "allow" });
  });

  it("rejects a stale page set, account or mailbox before applying a permission edit", async () => {
    const initial = await read();
    const patch = { permissions: [{ key: "api:read", effect: "deny" }], pages: [] };
    await db.exec("UPDATE page_access SET status='suspended' WHERE id='dashboard'");
    expect((await save(initial, "permissions", patch)).status).toBe(409);
    const same = await read();
    await db.exec("UPDATE users SET name='Updated' WHERE id='target'");
    expect((await save(same, "permissions", patch)).status).toBe(409);
    const bound = await read();
    await db.exec("DELETE FROM external_identities");
    expect((await signIn(bound, "allow")).status).toBe(409);
    expect((await signIn(await read(), "allow")).status).toBe(400);
    expect(await auditCount()).toBe(0);
  });

  it.each([
    ["target", "UPDATE users SET system_role='owner' WHERE id='target'"],
    ["operator", "UPDATE users SET system_role='user' WHERE id='operator'"],
    ["grants", "UPDATE user_permissions SET effect='deny' WHERE id='read'"],
    ["page", "UPDATE page_access SET status='disabled' WHERE id='profile'"],
    ["mailbox", "UPDATE external_identities SET provider_user_id='second-id'"],
  ])("checks the %s again inside the writing transaction", async (domain, update) => {
    const data = await read();
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      await db.exec(update);
      return batch(statements);
    });
    const result = domain === "mailbox" ? await signIn(data, "allow") : await save(data, "permissions", {
      permissions: [{ key: "api:write", effect: "allow" }], pages: [{ pageKey: "docs", status: "active" }],
    });
    expect(result.status).toBe(409);
    const current = await stored();
    expect(current.permissions.find((row) => row.id === "write")?.effect).toBe("deny");
    expect(current.permissions.some((row) => row.permission_key === "codex.access")).toBe(false);
    expect(current.pages.some((row) => row.page_key === "docs")).toBe(false);
    expect(await auditCount()).toBe(0);
  });

  it("rechecks a delegated editor whose authorization changed before the batch", async () => {
    await db.exec(`UPDATE users SET system_role='user' WHERE id='operator';
      INSERT INTO user_permissions (id,user_id,permission_key,effect,created_at) VALUES
        ('delegate-view','operator','admin:users:view','allow','2026'),
        ('delegate-edit','operator','admin:permissions:edit','allow','2026')`);
    const data = await read();
    const before = await stored();
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      await db.exec("DELETE FROM user_permissions WHERE id='delegate-edit'");
      return batch(statements);
    });
    expect((await save(data, "services", { services: [{ serviceKey: "chemvault_user", status: "active" }] })).status).toBe(409);
    expect(await stored()).toEqual(before);
    expect(await auditCount()).toBe(0);
  });

  it("rolls back the audit and all grants if a later page write fails", async () => {
    const before = await stored();
    await db.exec("CREATE TRIGGER fail_test BEFORE INSERT ON page_access BEGIN SELECT RAISE(ABORT,'simulated write failure'); END");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await save(await read(), "permissions", {
      permissions: [{ key: "api:write", effect: "allow" }], pages: [{ pageKey: "docs", status: "active" }],
    });
    expect(result.status).toBe(500);
    expect(await stored()).toEqual(before);
    expect(await auditCount()).toBe(0);
  });
});
