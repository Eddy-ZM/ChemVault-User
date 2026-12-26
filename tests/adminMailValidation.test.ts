import { describe, expect, it } from "vitest";
import {
  mailboxChanges,
  parseMailboxAddress,
  parseMailboxAliases,
  parseMailboxFields,
  parseMailboxQuota,
  parseReferenceImport,
} from "../functions/_shared/adminMailValidation";

const address = "main@example.test";
const mailbox = {
  mailAddress: address,
  displayName: "Existing",
  mailStatus: "suspended",
  aliases: ["alias@example.test"],
  mailboxQuotaMb: 256,
} as const;

describe("Admin mailbox drafts", () => {
  it("normalizes addresses and enforces the same alias contract in preview and writes", () => {
    expect(parseMailboxAddress(" MAIN@Example.Test ")).toBe(address);
    expect(parseMailboxAliases([" SECOND@Example.Test "], address)).toEqual(["second@example.test"]);
    for (const value of [
      ["invalid"], [" "], [address.toUpperCase()], ["x@example.test", "X@example.test "],
      ["a@example.test,b@example.test"], Array.from({ length: 21 }, (_, i) => i + "@example.test"),
      [false], null, "",
    ]) expect(() => parseMailboxAliases(value, address)).toThrow();
  });

  it("applies address validation to assignments, aliases and reference imports", () => {
    expect(parseMailboxAddress("Member+team@école.example")).toBe("member+team@école.example");
    for (const email of [
      "u@example.test/path", "u@example.test:80", "u@-bad.example", "u@bad-.example", "u@bad..example",
      "u@host_name.test", "u(1)@example.test", "u@example.test?copy", "u@demo.test@a.test", "a..b@example.test",
      "a".repeat(65) + "@example.test", "a@" + "b".repeat(64) + ".test",
      "a@" + ("longlabel.".repeat(26)) + "test",
    ]) {
      expect(() => parseMailboxAddress(email)).toThrow(/valid email/);
      expect(() => parseMailboxAliases([email], address)).toThrow(/valid email/);
      expect(() => parseReferenceImport({ adminUsers: [{ email }] })).toThrow(/valid email/);
    }
  });

  it("keeps zero separate from blank, invalid and unsafe quotas", () => {
    expect(parseMailboxQuota(0)).toBe(0);
    expect(parseMailboxQuota(" 2048 ")).toBe(2048);
    for (const value of ["", " ", "1.5", -1, "1e3", false, null, [], Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => parseMailboxQuota(value)).toThrow(/MB/);
    }
  });

  it("preserves omitted fields, limits a quota edit to one change and rejects lifecycle or mail role writes", () => {
    const before = { ...mailbox, aliases: [...mailbox.aliases] };
    const after = parseMailboxFields({ mailboxQuotaMb: "1024" }, before);
    expect(after).toEqual({ ...before, mailboxQuotaMb: 1024 });
    expect(mailboxChanges(before, after)).toEqual([{ field: "mailboxQuotaMb", before: 256, after: 1024 }]);
    expect(mailboxChanges(before, parseMailboxFields({ mailAddress: address.toUpperCase() }, before))).toEqual([]);
    for (const invalid of [
      { mailAddress: before.aliases[0] }, { mailStatus: "deleted" }, { mailStatus: "deletion_pending" },
      { mailRole: "mailbox_super" }, { canLoginMail: true }, { canSend: false }, { canReceive: false },
      { aliases: ["bad"] }, { displayName: "x".repeat(161) },
    ]) expect(() => parseMailboxFields(invalid, before)).toThrow();
  });
});

describe("Reference-only Mail imports", () => {
  it("validates both roles, defaults missing names, and does not mutate its input", () => {
    const draft = {
      adminUsers: [{ email: " TEAM@example.test ", name: " Team " }],
      superUsers: [{ email: "owner@example.test" }],
    };
    const snapshot = JSON.stringify(draft);
    expect(parseReferenceImport(draft)).toEqual([
      { email: "team@example.test", name: "Team", mailRole: "admin" },
      { email: "owner@example.test", name: "owner@example.test", mailRole: "super" },
    ]);
    expect(JSON.stringify(draft)).toBe(snapshot);
  });

  it("rejects empty lists, wrong types, unknown fields and malformed addresses", () => {
    for (const value of [
      null, [], {}, { adminUsers: [], superUsers: [] }, { superUsers: {} }, { users: [] },
      { adminUsers: [null] }, { adminUsers: [{ email: "x@bad" }] }, { adminUsers: [{ email: address, name: true }] },
      { adminUsers: [{ email: address, canSend: true }] }, { superUsers: [{ email: address }], adminUser: [] },
    ]) expect(() => parseReferenceImport(value)).toThrow();
  });

  it("rejects same-role duplicates and cross-role conflicts after normalization", () => {
    const row = { email: address };
    const duplicate = { email: " MAIN@EXAMPLE.TEST " };
    expect(() => parseReferenceImport({ superUsers: [row, duplicate] })).toThrow(/duplicate/i);
    expect(() => parseReferenceImport({ superUsers: [row], adminUsers: [duplicate] })).toThrow(/conflict/i);
  });
});
