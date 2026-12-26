import { describe, expect, it } from "vitest";
import {
  buildPageDraft,
  buildPermissionDraft,
  buildPermissionPageGroups,
  getPagePermissionLevel,
} from "../src/routes/UserPermissionEditor";
import type { PermissionDefinition } from "../src/lib/types";

function definition(key: string): PermissionDefinition {
  return { id: key, key, name: key, description: null, category: key.split(":")[0] };
}

describe("page-oriented permission editor", () => {
  it("keeps one page group while separating read and management actions", () => {
    const definitions = [
      definition("page:file:view"),
      definition("file:read"),
      definition("file:upload"),
      definition("file:delete"),
      definition("service:chemvault_file:access"),
      definition("api:read"),
      definition("api:write"),
    ];
    const groups = buildPermissionPageGroups(definitions, [{
      key: "file",
      name: "File",
      path: "/file",
      permissionKeys: ["page:file:view", "file:read", "file:upload", "file:delete"],
    }]);

    const file = groups.find((group) => group.key === "file");
    expect(file?.readPermissions.map((permission) => permission.key)).toEqual(["page:file:view", "file:read"]);
    expect(file?.managementPermissions.map((permission) => permission.key)).toEqual(["file:upload", "file:delete"]);
    expect(groups.find((group) => group.key === "api")?.permissionKeys).toEqual(["api:read", "api:write"]);
    expect(groups.some((group) => group.permissionKeys.includes("service:chemvault_file:access"))).toBe(false);
  });

  it("lets an explicit page block override otherwise effective management permissions", () => {
    const [group] = buildPermissionPageGroups(
      [definition("page:admin_users:view"), definition("admin:users:edit")],
      [{ key: "admin_users", name: "Admin Users", path: "/admin/users", permissionKeys: ["page:admin_users:view", "admin:users:edit"] }],
    );
    const effective = new Set(["page:admin_users:view", "admin:users:edit"]);

    expect(getPagePermissionLevel(group, effective, "active")).toBe("manage");
    expect(getPagePermissionLevel(group, effective, "disabled")).toBe("denied");
    expect(getPagePermissionLevel(group, new Set(["page:admin_users:view"]), "inherit")).toBe("read");
  });

  it("preserves missing direct rules as inherit", () => {
    const definitions = [definition("page:file:view"), definition("file:upload")];
    expect(buildPermissionDraft(definitions, [{ key: "file:upload", effect: "deny" }])).toEqual({
      "page:file:view": "inherit",
      "file:upload": "deny",
    });
    expect(buildPageDraft(
      [{ key: "file", name: "File", path: "/file", permissionKeys: [] }],
      [],
    )).toEqual({ file: "inherit" });
  });
});
