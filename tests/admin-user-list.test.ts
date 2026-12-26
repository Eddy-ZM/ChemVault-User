import { describe, expect, it } from "vitest";
import {
  accountRestrictions, accountState, blankFilters, changeNewIdentity, createAccountPayload, createUserListHistory,
  editFields, initialUserFilters, listingQuery, newAccount, reviewAccount, reviewedUser,
} from "../src/lib/adminUserList";
import type { User } from "../src/lib/types";

const actor = { id: "actor", role: "free", systemRole: "admin", status: "active", globalStatus: "active" } as User;
const target: User = { ...actor, id: "one", systemRole: "user", updatedAt: "1" };

describe("admin directory history and review", () => {
  it("recovers one history entry including focus, search and page without leaking state to another operator", () => {
    const history = createUserListHistory();
    const filters = { ...initialUserFilters("?mail=unassigned&systemRole=staff&q=ignore"), q: "name@example.test" };
    const view = { filters, page: 3, y: 420, focus: "one:details" };
    history.save("actor", "entry1", view);
    history.save("actor", "entry2", { ...view, filters: blankFilters, page: 1 });
    expect(history.get("actor", "entry1")).toEqual(view);
    expect(history.get("actor", "entry2")?.filters.q).toBe("");
    expect(history.get("someone-else", "entry1")).toBeUndefined();
    expect(initialUserFilters("?mail=assigned&q=private").q).toBe("");
    expect(initialUserFilters("?role=invalid&mail=invalid")).toEqual(blankFilters);
    expect(new URLSearchParams(listingQuery(filters, 3)).get("q")).toBe("name@example.test");
    expect(listingQuery(blankFilters, 1)).toBe("page=1&pageSize=25");
  });

  it("does not reset the global block when only a role changes, and previews both statuses on activation", () => {
    const blocked = { ...target, globalStatus: "disabled" };
    expect(accountState(blocked)).toBe("disabled");
    const review = reviewAccount(blocked, { ...editFields(blocked), role: "pro" });
    expect(review).toMatchObject({ patch: { role: "pro" }, needsConfirmation: false });
    expect(Object.keys(review.patch)).toEqual(["role"]);
    const activate = reviewAccount(blocked, { ...editFields(blocked), status: "active" });
    expect(activate.changes).toMatchObject([{ field: "status", before: "Account Active / Global Disabled", after: "Active" }]);
    expect(activate.needsConfirmation).toBe(true);
    expect(reviewedUser(blocked)).toMatchObject({ expectedUserId: "one", expectedGlobalStatus: "disabled", expectedUpdatedAt: "1" });
  });

  it("marks both compatibility admin roles and privileged system roles for confirmation", () => {
    for (const patch of [{ role: "admin" }, { systemRole: "admin" }, { systemRole: "owner" }] as const) {
      expect(reviewAccount(target, { ...editFields(target), ...patch }).needsConfirmation).toBe(true);
    }
    expect(accountRestrictions(actor, actor)).toMatchObject({ canEdit: false, canDelete: false });
    expect(accountRestrictions(actor, { ...target, systemRole: "owner" })).toMatchObject({ canEdit: false, canDelete: false });
    expect(accountRestrictions(actor, { ...target, globalStatus: "deletion_pending" })).toMatchObject({
      canEdit: false, canDelete: true, canAssign: false, pending: true,
    });
  });

  it("preserves edited mailbox values even if they were cleared or matched an earlier suggestion", () => {
    const draft = changeNewIdentity(changeNewIdentity(newAccount, "name", "First"), "email", "first@example.test");
    expect(draft.mailbox.mailAddress).toBe("first@chemvault.science");
    const edited = { ...draft, editedAddress: true, editedDisplayName: true, mailbox: { ...draft.mailbox, displayName: "Custom" } };
    const next = changeNewIdentity(changeNewIdentity(edited, "email", "next@example.test"), "name", "Next");
    expect(next.mailbox).toEqual(edited.mailbox);
    const cleared = changeNewIdentity({ ...edited, mailbox: { ...edited.mailbox, mailAddress: "" } }, "email", "last@example.test");
    expect(cleared.mailbox.mailAddress).toBe("");
    expect(createAccountPayload(cleared).mailAccount).toBeNull();
    expect(() => createAccountPayload({ ...cleared, assignMailbox: true })).toThrow();
    expect(cleared.name).toBe("First");
    expect(cleared.email).toBe("last@example.test");
    const invalid = { ...next, assignMailbox: true, mailbox: { ...next.mailbox, aliases: "not-an-address" } };
    expect(() => createAccountPayload(invalid)).toThrow(/Alias/);
    expect(createAccountPayload({ ...next, assignMailbox: true }).mailAccount).toMatchObject({
      displayName: "Custom", mailboxQuotaMb: 1024, mailAddress: "first@chemvault.science",
    });
  });
});
