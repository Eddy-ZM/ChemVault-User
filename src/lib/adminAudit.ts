import { qtmPermission } from "../../functions/_shared/accessPolicy";
import { roleLabel } from "./adminUserList";
import type { AuditLog } from "./types";

const names: Record<string, string> = {
  "user.create": "User created", "user.update": "Account update",
  "user.permissions.update": "Permission update", "user.services.update": "Service access update",
  "user.pages.update": "Page access update", "user.role.update": "Role update",
  "user.delete.admin": "User deletion", "user.delete.self": "Account closed by user",
  "user.delete.admin.force_local": "Forced local removal", "user.delete.pending": "Deletion pending",
  "user.status.update": "Status update", "mail_account.create": "Mailbox assignment",
  "mail_account.update": "Mailbox update", "mail_account.delete": "Mailbox deletion",
  "mail_admin_sync.manual": "Manual mail import", "mail_admin_sync.run_requested": "Mail sync requested",
  "permission.create": "Permission definition created", "permission.update": "Permission definition update",
};

export function formatUtc(time: string | null | undefined) {
  if (!time) return "Unknown";
  const parsed = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time) ? time.replace(" ", "T") + "Z" : time);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 16).replace("T", " ") + " UTC" : "Unknown";
}

export function eventName(action: string) {
  if (!action) return "Unknown event";
  return Object.prototype.hasOwnProperty.call(names, action) ? names[action] :
    action.replace(/[._-]/g, " ").replace(/^./, (first) => first.toUpperCase());
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function displayValue(value: unknown) {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

const fieldLabels = new Map([
  ["role", "Account role"], ["systemRole", "System role"], ["status", "Account status"],
  ["globalStatus", "Global status"], ["mailRole", "Mail role"], ["mailStatus", "Mailbox status"],
  ["mailboxQuotaMb", "Mailbox quota"], ["key", "Key"], ["created", "Created"], ["updated", "Updated"],
  ["skipped", "Skipped"], ["failed", "Failed"], ["permission:" + qtmPermission, "QTM Workspace"],
  ["permission:codex.access", "OpenAI Codex SSO"],
]);

// Keep the original key and numeric values in the separate technical view.
function fieldValue(field: string, value: string) {
  if (field === "mailboxQuotaMb") return value + " MB";
  if (field === "mailRole" && value.startsWith("mailbox_")) {
    return value === "mailbox_super" ? "Super admin" : roleLabel(value.slice("mailbox_".length));
  }
  if (["role", "systemRole", "status", "globalStatus", "mailStatus"].includes(field) ||
      /^(permission|page|service):/.test(field)) return roleLabel(value);
  return value;
}

export function auditSummary(log: AuditLog) {
  const details = record(log.details) ? log.details : {};
  const result = displayValue(details.result);
  const changes = Array.isArray(details.changes) ? details.changes.flatMap((item) => {
    if (!record(item)) return [];
    const field = displayValue(item.field);
    const before = displayValue(item.before);
    const after = displayValue(item.after);
    if (!field || !before || !after || before === after) return [];
    return [{
      field: fieldLabels.get(field) ?? field,
      before: fieldValue(field, before), after: fieldValue(field, after),
    }];
  }) : [];
  const snapshot = ["permissions", "services", "pages"].flatMap((key) => {
    const list = details[key];
    if (!Array.isArray(list)) return [];
    return list.flatMap((item) => {
      if (!record(item)) return [];
      const label = displayValue(item.key ?? item.serviceKey ?? item.pageKey);
      const value = displayValue(item.effect ?? item.status);
      return label && value ? [{ label, value: roleLabel(value) }] : [];
    });
  });
  for (const [key, value] of Object.entries(details)) {
    const text = displayValue(value);
    if (key !== "result" && text) snapshot.push({ label: fieldLabels.get(key) ?? key, value: fieldValue(key, text) });
  }
  const hasSnapshot = snapshot.length > 0 || [details.permissions, details.pages, details.services].some(Array.isArray);
  return {
    title: eventName(log.action), changes, snapshot, hasSnapshot,
    result: ["success", "failed", "completed", "pending", "denied", "skipped", "unavailable"].includes(result)
      ? result[0].toUpperCase() + result.slice(1) : "Not recorded",
    actor: log.actorName || (log.actorUserId ? "Unavailable user" : "Not recorded"),
    target: log.targetName || (log.targetUserId ? "Unavailable user" : log.resourceType?.replace(/_/g, " ") || "Not recorded"),
  };
}
