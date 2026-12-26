import { describe, expect, it } from "vitest";
import { decidePermission, decideService, qtmPermission, type AccessRules } from "../functions/_shared/accessPolicy";
import { isQtmOwner } from "../functions/_shared/qtmAccess";

describe("QTM access boundary", () => {
  const base: AccessRules = {
    active: true, systemRole: "owner", bootstrapPermissions: [],
    rolePermissions: [{key: qtmPermission, effect: "allow"}],
    userPermissions: [{key: qtmPermission, effect: "allow"}],
    services: [{key:"qtm", status:"active"}], pages: [],
  };
  it("does not trust a matching email on a new account", () => {
    expect(isQtmOwner({ id: "new", email: "ziwen.mu@chemvault.science" })).toBe(false);
  });
  it.each(["user", "staff", "admin", "super_admin", "owner"])("rejects unrelated %s even with all grants", (systemRole) => {
    const rules = { ...base, systemRole };
    expect(decidePermission(rules, qtmPermission).allowed).toBe(false);
    expect(decideService(rules, "qtm").allowed).toBe(false);
  });
  it("allows the bound identity only while active and not denied", () => {
    const rules = { ...base, bootstrapPermissions: [qtmPermission], userPermissions: [] };
    expect(decideService(rules, "qtm").allowed).toBe(true);
    expect(decidePermission({ ...rules, active:false }, qtmPermission).allowed).toBe(false);
    for (const k of ["rolePermissions", "userPermissions"]) {
      expect(decidePermission({ ...rules, [k]: [{ key:qtmPermission, effect:"deny" }] }, qtmPermission).allowed).toBe(false);
    }
  });
});
