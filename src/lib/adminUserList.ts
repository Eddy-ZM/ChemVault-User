import { parseMailboxFields } from "../../functions/_shared/adminMailValidation";
import type { SystemRole, User, UserRole, UserStatus } from "./types";

export const accountRoles: UserRole[] = ["free", "pro", "admin"];
export const systemRoles: SystemRole[] = ["user", "staff", "service_admin", "admin", "super_admin", "owner"];
export const editableStatuses: UserStatus[] = ["active", "suspended", "disabled"];
export const allStatuses: UserStatus[] = [...editableStatuses, "deletion_pending", "deleted"];
export const pageSize = 25;

export const blankFilters = { q: "", role: "", systemRole: "", status: "", mail: "", excludeDeleted: false };
export type UserFilters = typeof blankFilters;
export type UserListSnapshot = { filters: UserFilters; page: number; y: number; focus: string; filtersOpen?: boolean };

// The query may be an email address. Keep it out of navigation URLs, router
// state and durable storage. Only an opaque entry key travels between pages.
export function createUserListHistory() {
  const entries = new Map<string, UserListSnapshot>();
  function key(actor: string, entry: string) {
    return JSON.stringify([actor, entry]);
  }
  return {
    save(actor: string, entry: string, snapshot: UserListSnapshot) {
      const id = key(actor, entry);
      entries.delete(id);
      entries.set(id, { ...snapshot, filters: { ...snapshot.filters } });
      if (entries.size > 30) entries.delete(entries.keys().next().value!);
    },
    get(actor: string, entry: string) {
      return entries.get(key(actor, entry));
    },
  };
}

export function initialUserFilters(search: string): UserFilters {
  const params = new URLSearchParams(search);
  const select = (name: string, available: string[]) => {
    const value = params.get(name) || "";
    return available.includes(value) ? value : "";
  };
  return {
    q: "", role: select("role", accountRoles), systemRole: select("systemRole", systemRoles),
    status: select("status", allStatuses), mail: select("mail", ["assigned", "unassigned"]),
    excludeDeleted: params.get("excludeDeleted") === "1",
  };
}

export function listingQuery(filters: UserFilters, page: number) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  for (const key of ["q", "role", "systemRole", "status", "mail"] as const) {
    if (filters[key].trim()) params.set(key, filters[key].trim());
  }
  if (filters.excludeDeleted) params.set("excludeDeleted", "1");
  return params.toString();
}

export function roleLabel(value: string) {
  return value ? value[0].toUpperCase() + value.slice(1).replace(/_/g, " ") : "Unknown";
}

export function accountState(user: Pick<User, "status" | "globalStatus">) {
  return (["deleted", "deletion_pending", "suspended", "disabled"] as const)
    .find((state) => state === user.status || state === user.globalStatus) ?? (user.globalStatus || user.status);
}

export function canGrantRole(actor: User, next: SystemRole) {
  if (next === "owner") return actor.systemRole === "owner";
  if (next === "super_admin") return ["owner", "super_admin"].includes(actor.systemRole);
  return true;
}

export function accountRestrictions(actor: User, user: User) {
  const state = accountState(user);
  let reason = "";
  if (user.id === actor.id) reason = "This is your own account. Ask another administrator to manage your access.";
  else if (state === "deleted") reason = "This account was deleted.";
  else if (!canGrantRole(actor, user.systemRole)) reason = user.systemRole === "owner"
    ? "Only an owner can manage this account." : "A super admin or owner must manage this account.";
  else if (!allStatuses.includes(state as UserStatus)) reason = "Review the unrecognized global status before editing.";

  const pending = state === "deletion_pending";
  const owner = user.systemRole === "owner";
  return {
    pending, owner,
    canEdit: !reason && !pending,
    canDelete: !reason && !owner,
    canAssign: !reason && !pending && !user.mailAddress && !user.mailCount,
    reason: reason || (pending ? "Cleanup is pending. Access is blocked until deletion finishes."
      : owner ? "An owner cannot be demoted, disabled or deleted." : ""),
  };
}

export function reviewedUser(user: User) {
  return {
    expectedUserId: user.id, expectedUpdatedAt: user.updatedAt, expectedStatus: user.status,
    expectedGlobalStatus: user.globalStatus, expectedRole: user.role, expectedSystemRole: user.systemRole,
  };
}

export function editFields(user: User) {
  return { role: user.role, systemRole: user.systemRole, status: accountState(user) as UserStatus };
}

export type AccessFields = ReturnType<typeof editFields>;

export function reviewAccount(user: User, draft: AccessFields) {
  const previous = editFields(user);
  const patch: Partial<AccessFields> = {};
  const changes: { field: keyof AccessFields; label: string; before: string; after: string }[] = [];
  for (const field of ["role", "systemRole", "status"] as const) {
    if (previous[field] === draft[field]) continue;
    const before = field === "status" && user.status !== user.globalStatus
      ? `Account ${roleLabel(user.status)} / Global ${roleLabel(user.globalStatus)}`
      : roleLabel(previous[field]);
    changes.push({
      field, before, after: roleLabel(draft[field]),
      label: { role: "Account role", systemRole: "System role", status: "Account and global status" }[field],
    });
    Object.assign(patch, { [field]: draft[field] });
  }
  const needsConfirmation = Boolean(patch.systemRole || patch.status ||
    (patch.role && (user.role === "admin" || draft.role === "admin")));
  return { changes, patch, needsConfirmation };
}

export interface MailDraft {
  mailAddress: string;
  displayName: string;
  mailboxQuotaMb: string;
  aliases: string;
}

export function suggestedMailbox(email: string, name: string): MailDraft {
  const localPart = email.trim().split("@")[0].replace(/[^a-z0-9._-]/gi, ".")
    .replace(/\.+/g, ".").replace(/^\.|\.$/g, "").toLowerCase();
  return {
    mailAddress: localPart ? localPart + "@chemvault.science" : "",
    displayName: name, mailboxQuotaMb: "1024", aliases: "",
  };
}

export function mailboxPayload(draft: MailDraft, defaultName: string) {
  const { mailAddress, displayName, aliases, mailboxQuotaMb } = parseMailboxFields({
    ...draft,
    aliases: draft.aliases.trim() ? draft.aliases.split(",").map((item) => item.trim()) : [],
  });
  return { mailAddress, displayName: displayName || defaultName.trim(), aliases, mailboxQuotaMb };
}

export const newAccount = {
  name: "", email: "", password: "", institution: "", fieldOfInterest: "",
  role: "free" as UserRole, systemRole: "user" as SystemRole, status: "active" as UserStatus,
  assignMailbox: false, mailbox: suggestedMailbox("", ""), editedAddress: false, editedDisplayName: false,
};

export function changeNewIdentity(form: typeof newAccount, field: "name" | "email", value: string) {
  const next = { ...form, [field]: value };
  const suggested = suggestedMailbox(next.email, next.name);
  return { ...next, mailbox: {
    ...next.mailbox,
    mailAddress: form.editedAddress ? form.mailbox.mailAddress : suggested.mailAddress,
    displayName: form.editedDisplayName ? form.mailbox.displayName : suggested.displayName,
  } };
}

export function createAccountPayload(form: typeof newAccount) {
  const { name, email, password, institution, fieldOfInterest, role, systemRole, status, assignMailbox } = form;
  if (!name.trim()) throw new Error("Enter a display name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new Error("Enter a valid primary email.");
  if (password && password.length < 8) throw new Error("Use at least 8 characters for a temporary password.");
  return {
    name: name.trim(), email: email.trim().toLowerCase(), password, institution, fieldOfInterest,
    role, systemRole, status, assignMailbox, mailAccount: assignMailbox ? mailboxPayload(form.mailbox, name) : null,
  };
}
