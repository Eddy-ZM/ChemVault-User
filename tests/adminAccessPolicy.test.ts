import { describe, expect, it } from "vitest";
import { evaluateAccessPath, pageServiceMap, type AccessPathData } from "../functions/_shared/accessPolicy";
import { pagePermissionGroups, serviceCatalog } from "../functions/_shared/permissionCatalog";
import { canAccessPage, canAccessService, evaluateAccessCheck, evaluatePermission } from "../functions/_shared/permissions";
import type { AccessSnapshot, UserRow } from "../functions/_shared/types";

const settings: AccessPathData = {
  status: "active", globalStatus: "active", systemRole: "user",
  bootstrapPermissions: [], samlMailbox: null,
  permissions: [{ key: "page:dashboard:view", effect: "allow" }],
  rolePermissions: [{ key: "service:chemvault_user:access", effect: "allow" }],
  serviceAccess: [], pageAccess: [], pageGroups: pagePermissionGroups,
};

describe("admin saved and draft access decisions", () => {
  it.each(["user", "owner"])("rejects retired web grants for %s without changing Lab or generic app grants", systemRole => {
    const services = ["chemvault_app", "chemvault_extract", "chemvault_lab", "app", "apple"];
    const data = {
      ...settings, systemRole,
      serviceAccess: services.map(serviceKey => ({ serviceKey, status: "active" })),
      pageAccess: [{ pageKey: "extract", status: "active" }],
      permissions: [...services.map(key => "service:" + key + ":access"), "page:extract:view"]
        .map(key => ({ key, effect: "allow" as const })),
    };
    for (const service of services) {
      const active = !["chemvault_app", "chemvault_extract"].includes(service);
      expect(evaluateAccessPath(data, { service }).allowed).toBe(active);
      expect(evaluateAccessPath(data, { permission: "service:" + service + ":access" }).allowed).toBe(active);
    }
    expect(evaluateAccessPath(data, { page: "extract" }).allowed).toBe(false);
    expect(evaluateAccessPath(data, { permission: "page:extract:view" }).allowed).toBe(false);
  });

  it("keeps service, page and operation decisions visible when another gate blocks them", () => {
    const data = { ...settings, serviceAccess: [{ serviceKey: "chemvault_user", status: "suspended" }] };
    const result = evaluateAccessPath(data, { page: "dashboard", permission: "page:dashboard:view" });
    expect(result).toMatchObject({
      allowed: false, blockedBy: "service", serviceKey: "chemvault_user", reason: "service_disabled",
      service: { allowed: false }, page: { allowed: true }, permission: { allowed: true },
    });

    expect(evaluateAccessPath(settings, { page: "dashboard" })).toMatchObject({
      allowed: true, blockedBy: null, service: { reason: "allowed_by_role_permission" },
    });
    expect(evaluateAccessPath({ ...settings, rolePermissions: [] }, { page: "dashboard" })).toMatchObject({
      allowed: false, blockedBy: "service", reason: "missing_permission",
    });
    expect(evaluateAccessPath({ ...settings, pageAccess: [{ pageKey: "dashboard", status: "disabled" }] }, { page: "dashboard" }))
      .toMatchObject({ allowed: false, blockedBy: "page", reason: "page_disabled" });
    expect(evaluateAccessPath({ ...settings, pageAccess: [{ pageKey: "profile", status: "active" }] }, { permission: "page:profile:edit" }))
      .toMatchObject({ allowed: false, blockedBy: "permission", page: { allowed: true } });
    expect(evaluateAccessPath({ ...settings, rolePermissions: [...settings.rolePermissions, { key: "page:dashboard:view", effect: "deny" }] }, { page: "dashboard" }))
      .toMatchObject({ allowed: false, blockedBy: "page", reason: "denied_by_role_permission" });
    expect(evaluateAccessPath({ ...data, globalStatus: "disabled", systemRole: "owner" }, { page: "dashboard" }))
      .toMatchObject({ allowed: false, blockedBy: "account", reason: "user_inactive" });
  });

  it("agrees with the worker for every catalog path and keeps individual checks distinct", () => {
    const services = new Set(serviceCatalog.map(({ key }) => key));
    expect(Object.keys(pageServiceMap).sort()).toEqual(pagePermissionGroups.map(({ key }) => key).sort());
    for (const group of pagePermissionGroups) {
      const service = pageServiceMap[group.key];
      expect(services.has(service)).toBe(true);
      for (const key of group.permissionKeys) {
        const user = { email: "member@example.test", status: "active", global_status: "active", system_role: "staff" } as UserRow;
        const snapshot: AccessSnapshot = {
          userPermissions: [{ key, effect: "allow" }], rolePermissions: [],
          services: [{ key: service, status: "disabled" }], pages: [{ key: group.key, status: "active" }],
        };
        const result = evaluateAccessPath({
          ...settings, rolePermissions: [], permissions: snapshot.userPermissions,
          pageAccess: [{ pageKey: group.key, status: "active" }],
          serviceAccess: [{ serviceKey: service, status: "disabled" }],
        }, { permission: key });
        expect(result.service).toEqual(canAccessService(user, snapshot, service));
        expect(result.page).toEqual(canAccessPage(user, snapshot, group.key));
        expect(result.permission).toEqual(evaluatePermission(user, snapshot, key));
        expect(result.allowed).toBe(evaluateAccessCheck(user, snapshot, { service, page: group.key }).allowed);
        expect(result.allowed).toBe(false);
        expect(result.permission?.allowed).toBe(true);
      }
    }
  });

  it("requires every explicitly supplied gate while retaining permission-only lookups", () => {
    const user = { email: "member@example.test", status: "active", global_status: "active", system_role: "staff" } as UserRow;
    const input = { service: "chemvault_file", page: "file", permission: "file:upload" };
    const snapshot: AccessSnapshot = {
      userPermissions: [{ key: input.permission, effect: "allow" }], rolePermissions: [],
      services: [{ key: input.service, status: "disabled" }], pages: [{ key: input.page, status: "active" }],
    };
    expect(evaluateAccessCheck(user, snapshot, { permission: input.permission }).allowed).toBe(true);
    expect(evaluateAccessCheck(user, snapshot, input)).toEqual({ allowed: false, reason: "service_disabled" });
    snapshot.services[0].status = "active";
    snapshot.pages[0].status = "suspended";
    expect(evaluateAccessCheck(user, snapshot, input)).toEqual({ allowed: false, reason: "page_disabled" });
    snapshot.pages[0].status = "active";
    expect(evaluateAccessCheck(user, snapshot, input)).toEqual({ allowed: true, reason: "allowed_by_user_permission" });
    snapshot.userPermissions[0].effect = "deny";
    expect(evaluateAccessCheck(user, snapshot, input)).toEqual({ allowed: false, reason: "denied_by_user_permission" });
  });

  it("requires the verified QTM identity even for owners with direct and role grants", () => {
    const input = { permission: "service:qtm:access" };
    const owner = { ...settings, systemRole: "owner", rolePermissions: [{ key: input.permission, effect: "allow" as const }] };
    expect(evaluateAccessPath(owner, input)).toMatchObject({ allowed: false, blockedBy: "permission" });
    const granted = { ...owner, permissions: owner.rolePermissions };
    expect(evaluateAccessPath(granted, input)).toMatchObject({ allowed: false, blockedBy: "permission" });
    expect(evaluateAccessPath({ ...granted, bootstrapPermissions: [input.permission] }, input)).toMatchObject({ allowed: true });
    expect(evaluateAccessPath({
      ...granted, bootstrapPermissions: [input.permission], rolePermissions: [{ key: input.permission, effect: "deny" }],
    }, input)).toMatchObject({ allowed: false, blockedBy: "permission", reason: "denied_by_role_permission" });
  });

  it("requires explicit SSO and a verified mailbox, including for owners", () => {
    const input = { permission: "codex.access" };
    const owner = { ...settings, systemRole: "owner", rolePermissions: [{ key: input.permission, effect: "allow" as const }] };
    expect(evaluateAccessPath(owner, input)).toMatchObject({ allowed: false, blockedBy: "permission" });
    const granted = { ...owner, permissions: owner.rolePermissions };
    expect(evaluateAccessPath(granted, input)).toMatchObject({ allowed: false, blockedBy: "mailbox" });
    expect(evaluateAccessPath({ ...granted, samlMailbox: "member@example.test" }, input)).toMatchObject({ allowed: true });
    expect(evaluateAccessPath({
      ...granted, samlMailbox: "member@example.test", rolePermissions: [{ key: input.permission, effect: "deny" }],
    }, input)).toMatchObject({ allowed: false, blockedBy: "permission", reason: "denied_by_role_permission" });
  });

  it("reports external Mail decisions as unknown and checks Representative Mail service entry independently", () => {
    const owner = { ...settings, systemRole: "owner" };
    for (const input of [{ service: "chemvault_mail" }, { permission: "mail:send" }]) {
      expect(evaluateAccessPath(owner, input)).toMatchObject({ allowed: null, blockedBy: "external" });
    }
    const input = { permission: "feature:uom-su-mail-system:full_access" };
    const entry = "service:uom-su-mail-system:access";
    expect(evaluateAccessPath(owner, input)).toMatchObject({
      allowed: false, blockedBy: "service", permission: { allowed: true, reason: "allowed_by_default" },
    });
    const approved = { ...owner, bootstrapPermissions: [entry] };
    expect(evaluateAccessPath(approved, input)).toMatchObject({ allowed: true, service: { reason: "allowed_by_bootstrap_identity" } });
    expect(evaluateAccessPath({ ...approved, permissions: [{ key: entry, effect: "deny" }] }, input))
      .toMatchObject({ allowed: false, blockedBy: "service" });
    expect(evaluateAccessPath({ ...approved, permissions: [{ key: input.permission, effect: "deny" }] }, input))
      .toMatchObject({ allowed: false, blockedBy: "permission" });
  });
});
