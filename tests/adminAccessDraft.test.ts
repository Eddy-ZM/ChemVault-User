import { describe, expect, it } from "vitest";
import {
  accessPayload, affectedPages, buildPermissionPageGroups, entryNote, initialAccess, levelInputs,
  optionalDependencies, permissionRows, previewAccess, stageChanges, type AccessSnapshot,
} from "../src/lib/adminAccess";
import { evaluateAccessPath } from "../functions/_shared/accessPolicy";
import { pagePermissionGroups, serviceCatalog } from "../functions/_shared/permissionCatalog";

function settings(): AccessSnapshot {
  const keys = [
    ...pagePermissionGroups.flatMap((group) => group.permissionKeys),
    ...serviceCatalog.map((service) => "service:" + service.key + ":access"),
    "service:custom:review", "service:custom:access", "codex.access", "service:qtm:access", "api:read",
  ];
  return {
    userId: "target", targetIdentity: { name: "Member", email: "member@example.test", role: "free", updatedAt: "1" },
    status: "active", globalStatus: "active", systemRole: "staff", canManageAccess: true, accessRestriction: null,
    rolePermissions: [], effectivePermissions: [], bootstrapPermissions: [],
    revisions: { permissions: "rules", pages: "pages", services: "services", saml: "sso", qtm: "workspace" },
    canManageQtm: true, canManageSaml: true, samlMailbox: "member@example.test",
    permissions: [
      { key: "page:dashboard:view", effect: "allow" }, { key: "file:upload", effect: "deny" },
      { key: "service:qtm:access", effect: "allow" }, { key: "codex.access", effect: "allow" }, { key: "hidden:unlisted", effect: "deny" },
      { key: "service:custom:review", effect: "allow" },
    ],
    pageAccess: [{ pageKey: "dashboard", status: "active" }, { pageKey: "hidden", status: "suspended" }],
    serviceAccess: [{ serviceKey: "chemvault_user", status: "suspended" }, { serviceKey: "chemvault_file", status: "active" }],
    pageGroups: pagePermissionGroups, serviceCatalog,
    definitions: keys.map((key) => ({ key, id: key, category: key.split(":")[0], name: key, description: null })),
  };
}

describe("scoped access previews and payloads", () => {
  it("restores inheritance with one explicit change and preserves every other value, including unlisted records", () => {
    const data = settings();
    const original = structuredClone(data);
    const changes = stageChanges(data, [], [{ domain: "permissions", key: "file:upload", value: "inherit" }]);
    const next = previewAccess(data, changes);
    expect(data).toEqual(original);
    expect(next.permissions).toEqual(data.permissions.filter((permission) => permission.key !== "file:upload"));
    expect(next.pageAccess).toEqual(data.pageAccess);
    expect(next.serviceAccess).toEqual(data.serviceAccess);
    expect(initialAccess(next).permissions["file:upload"]).toBe("inherit");
    expect(initialAccess(next).pages.security).toBe("inherit");
    expect(accessPayload(data, "permissions", changes)).toEqual({
      userId: "target", mode: "delta", expectedRevision: "rules", samlOnly: false, pages: [],
      permissions: [{ key: "file:upload", effect: "inherit" }],
    });
    expect(stageChanges(data, changes, [{ domain: "permissions", key: "file:upload", value: "deny" }])).toEqual([]);
    expect(() => accessPayload(data, "pages", changes)).toThrow(/scope/);
  });

  it("never proposes an administrative dependency or includes sign-in in page level changes", () => {
    const data = settings();
    const groups = buildPermissionPageGroups(data.definitions, data.pageGroups);
    expect(groups.every((group) => !group.permissions.some(({ key }) => key === "service:qtm:access"))).toBe(true);
    const ordinary = permissionRows(data, data, []);
    expect(ordinary.every((row) => !row.actions.some(({ definition }) => definition.key === "service:qtm:access"))).toBe(true);
    const all = stageChanges(data, [], groups.filter((row) => row.path).flatMap((row) => levelInputs(row, "manage")));
    expect(all.every((change) => change.key !== "codex.access" && !change.key.startsWith("service:"))).toBe(true);
    const suggested = optionalDependencies(data, all);
    expect(suggested).toContain("chemvault_docs");
    for (const key of ["chemvault_admin", "chemvault_main_admin", "chemvault_user", "chemvault_file"]) {
      expect(suggested).not.toContain(key);
    }
    const workspace = { domain: "permissions", key: "service:qtm:access", value: "deny" } as const;
    expect(() => accessPayload(data, "permissions", stageChanges(data, all, [workspace]))).toThrow(/separately/);
    expect(accessPayload(data, "permissions", stageChanges(data, [], [workspace]))).toMatchObject({
      expectedRevision: "workspace", qtmOnly: true, pages: [],
    });
    const signIn = { domain: "permissions", key: "codex.access", value: "deny" } as const;
    expect(() => accessPayload(data, "permissions", stageChanges(data, all, [signIn]))).toThrow(/separately/);
    expect(() => accessPayload(data, "permissions", stageChanges(data, [], [workspace, signIn]))).toThrow(/separately/);
    expect(accessPayload(data, "permissions", stageChanges(data, [], [signIn]))).toMatchObject({
      expectedRevision: "sso", samlOnly: true, expectedSamlMailbox: data.samlMailbox, pages: [],
    });
  });

  it("shows the affected actions and distinguishes service grants from custom keys", () => {
    const data = settings();
    const changes = stageChanges(data, [], [{ domain: "services", key: "chemvault_user", value: "active" }]);
    const next = previewAccess(data, changes);
    const dashboard = affectedPages(data, next).find((page) => page.key === "dashboard");
    expect(dashboard).toMatchObject({ current: { blockedBy: "service" }, next: { allowed: true },
      actions: [{ key: "page:dashboard:view", before: { allowed: false }, after: { allowed: true } }] });
    const rows = permissionRows(data, data, []);
    const mixed = rows.find((row) => row.key === "service_rules")!;
    expect(mixed.actions.some((action) => action.decision.allowed)).toBe(true);
    expect(mixed.search).toContain("blocked by service");
    expect(mixed.permissionKeys).not.toContain("service:custom:review");
    expect(mixed.permissionKeys).not.toContain("service:custom:access");
    const custom = rows.find((row) => row.key === "additional")!;
    expect(custom.actions.find((action) => action.definition.key === "service:custom:review")?.decision.allowed).toBe(true);
    expect(custom.permissionKeys).toContain("service:custom:access");
  });

  it("distinguishes signed-in, role-gated and external entry from the access check", () => {
    const data = settings();
    const note = (page: string) => entryNote(data, page, evaluateAccessPath(data, { page }));
    expect(note("dashboard")).toContain("sign-in");
    expect(note("admin_users")).toContain("requires an admin role");
    data.targetIdentity.role = "admin";
    expect(note("admin_users")).toContain("entry by role");
    expect(note("admin_services")).toContain("no local page");
    expect(note("docs")).toContain("unknown");
    data.globalStatus = "disabled";
    expect(note("dashboard")).toBe("Sign-in blocked");
  });
});
