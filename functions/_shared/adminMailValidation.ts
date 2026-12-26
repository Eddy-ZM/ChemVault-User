// Shared by the local previews and Pages handlers. No browser or database dependencies.
export const editableMailStatuses = ["active", "disabled", "suspended"] as const;

export interface MailboxFields {
  mailAddress: string;
  displayName: string | null;
  mailStatus: typeof editableMailStatuses[number];
  mailboxQuotaMb: number;
  aliases: string[];
}

export interface MailReference {
  email: string;
  name: string;
  mailRole: "admin" | "super";
}

export function isMailRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function parseMailboxAddress(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  const [local, domain, extra] = email.split("@");
  const encoder = new TextEncoder();
  const validPart = /^[\p{L}\p{M}\p{N}!#$%&'*+/=?^_\x60{|}~-]+$/u;
  // Validate the domain as labels, not as a URL with a path or port.
  const validLabel = /^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}\p{M}])?$/u;
  const labels = domain?.split(".") ?? [];
  if (extra !== undefined || encoder.encode(email).length > 254 || encoder.encode(local).length > 64 ||
      !local.split(".").every((part) => validPart.test(part)) || labels.length < 2 ||
      !labels.every((label) => label.length <= 63 && validLabel.test(label))) {
    throw new Error("Enter a valid email address.");
  }
  return email;
}

export function parseMailboxAliases(value: unknown, address: string): string[] {
  if (!Array.isArray(value) || value.length > 20) throw new Error("Use a list of up to 20 aliases.");
  const seen = new Set<string>();
  return value.map((item, index) => {
    let alias: string;
    try {
      alias = parseMailboxAddress(item);
    } catch {
      throw new Error(`Alias ${index + 1} needs a valid email address.`);
    }
    if (alias === address.trim().toLowerCase()) throw new Error("An alias cannot match its mailbox address.");
    if (seen.has(alias)) throw new Error(`Alias ${index + 1} appears more than once.`);
    seen.add(alias);
    return alias;
  });
}

export function parseMailboxQuota(value: unknown): number {
  const amount = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0) {
    throw new Error("Enter a whole number of MB, zero or more.");
  }
  return amount;
}

function displayName(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string" || value.trim().length > 160) {
    throw new Error("Use a display name of up to 160 characters.");
  }
  return value.trim() || null;
}

export function parseMailboxFields(input: Record<string, unknown>, current?: MailboxFields & { aliasesUnreadable?: boolean }): MailboxFields {
  if (["mailRole", "canSend", "canReceive", "canLoginMail"].some((field) => field in input)) {
    throw new Error("ChemVault Mail controls the Mail role, sending, receiving and sign-in.");
  }
  const mailStatus = "mailStatus" in input ? input.mailStatus : current?.mailStatus ?? "active";
  if (mailStatus !== "active" && mailStatus !== "disabled" && mailStatus !== "suspended") {
    throw new Error("Choose active, disabled or suspended. Deletion requires separate confirmation.");
  }

  const mailAddress = current && !("mailAddress" in input) ? current.mailAddress : parseMailboxAddress(input.mailAddress);
  if (current?.aliasesUnreadable && ("aliases" in input || mailAddress !== current.mailAddress)) {
    throw new Error("Stored aliases could not be read. Address and alias changes are unavailable.");
  }
  const aliases = "aliases" in input ? parseMailboxAliases(input.aliases, mailAddress) : current?.aliases ?? [];
  if (mailAddress !== current?.mailAddress && aliases.some((alias) => alias.trim().toLowerCase() === mailAddress)) {
    throw new Error("An alias cannot match its mailbox address.");
  }
  return {
    mailAddress,
    displayName: "displayName" in input ? displayName(input.displayName) : current?.displayName ?? null,
    mailStatus,
    mailboxQuotaMb: "mailboxQuotaMb" in input ? parseMailboxQuota(input.mailboxQuotaMb) : current?.mailboxQuotaMb ?? 1024,
    aliases,
  };
}

const fields = ["mailAddress", "displayName", "mailStatus", "mailboxQuotaMb", "aliases"] as const;
export function mailboxChanges(before: MailboxFields, after: MailboxFields) {
  return fields
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .map((field) => ({ field, before: before[field], after: after[field] }));
}

export function parseReferenceImport(value: unknown): MailReference[] {
  if (!isMailRecord(value) || Object.keys(value).some((key) => key !== "adminUsers" && key !== "superUsers")) {
    throw new Error("Use a JSON object with adminUsers, superUsers or both.");
  }
  const seen = new Map<string, MailReference>();
  for (const [key, mailRole] of [["adminUsers", "admin"], ["superUsers", "super"]] as const) {
    if (!(key in value)) continue;
    const rows = value[key];
    if (!Array.isArray(rows)) throw new Error(`${key} must be an array.`);
    for (const [index, row] of rows.entries()) {
      const label = `${key} row ${index + 1}`;
      if (!isMailRecord(row) || Object.keys(row).some((field) => field !== "email" && field !== "name")) {
        throw new Error(`${label} needs an email and an optional name only.`);
      }
      let email: string;
      try {
        email = parseMailboxAddress(row.email);
      } catch {
        throw new Error(`${label} needs a valid email address.`);
      }
      if ("name" in row && (typeof row.name !== "string" || row.name.trim().length > 160)) {
        throw new Error(`${label} needs a name of up to 160 characters or no name field.`);
      }
      const previous = seen.get(email);
      if (previous) {
        throw new Error(previous.mailRole === mailRole
          ? `Duplicate email in ${label}. Keep one record per address.`
          : `Role conflict in ${label}. Use only one role per address.`);
      }
      seen.set(email, { email, name: displayName(row.name) ?? email, mailRole });
    }
  }
  if (!seen.size) throw new Error("Include at least one adminUsers or superUsers record.");
  return [...seen.values()];
}
