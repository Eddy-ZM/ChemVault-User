import { qtmPermission } from "../../functions/_shared/accessPolicy";
import { pageServiceMap } from "../../functions/_shared/accessPolicy";
import type { PermissionDefinition } from "./types";

interface CategoryDisplay {
  label: string;
  description: string;
  order: number;
}

export interface PermissionDisplay {
  title: string;
  summary: string;
  categoryLabel: string;
  categoryDescription: string;
}

export interface PermissionDependency {
  serviceKey: string;
  permissionKey: string;
  label: string;
}

const categories: Record<string, CategoryDisplay> = {
  service: {
    label: "Service Access",
    description: "Controls whether a user can enter a ChemVault service.",
    order: 10,
  },
  feature: {
    label: "Feature Access",
    description: "Controls protected workspaces and features after service entry is allowed.",
    order: 15,
  },
  page: {
    label: "Page Access",
    description: "Controls visible pages and sections inside ChemVault products.",
    order: 20,
  },
  file: {
    label: "Files",
    description: "Controls file reading, upload, sharing, and file administration.",
    order: 30,
  },
  docs: {
    label: "Docs",
    description: "Controls document reading, editing, publishing, and documentation administration.",
    order: 40,
  },
  model: {
    label: "Molecule Studio",
    description: "Controls model viewing, editing, execution, and model administration.",
    order: 50,
  },
  admin: {
    label: "Administration",
    description: "Controls user management, permission management, service settings, audit, and system settings.",
    order: 70,
  },
  main_admin: {
    label: "Main Site Admin",
    description: "Controls Forms, Leads, and compliance administration on chemvault.science.",
    order: 75,
  },
  api: {
    label: "API",
    description: "Controls API read/write access and API key lifecycle actions.",
    order: 80,
  },
  custom: {
    label: "Custom",
    description: "Custom permissions defined by ChemVault administrators.",
    order: 90,
  },
};

const actionLabels: Record<string, string> = {
  access: "Access",
  admin: "Administer",
  create: "Create",
  delete: "Delete",
  edit: "Edit",
  manage: "Manage",
  manage_alias: "Manage aliases for",
  manage_quota: "Manage quota for",
  private_access: "Access private",
  public_manage: "Manage public",
  publish: "Publish",
  read: "Read",
  receive: "Receive",
  revoke: "Revoke",
  run: "Run",
  send: "Send",
  share: "Share",
  upload: "Upload",
  view: "View",
  write: "Write",
};

const resourceLabels: Record<string, string> = {
  admin: "Admin Console",
  admin_audit: "Admin Audit",
  admin_mail: "Admin Mail",
  admin_permissions: "Admin Permissions",
  admin_services: "Admin Services",
  admin_users: "Admin Users",
  chemvault_admin: "Admin Console",
  chemvault_app: "ChemVault App",
  chemvault_docs: "ChemVault Docs",
  chemvault_extract: "ChemVault Extract",
  chemvault_file: "ChemVault Files",
  chemvault_mail: "ChemVault Mail",
  chemvault_main: "ChemVault Main Site",
  chemvault_main_admin: "ChemVault Main Site Admin",
  chemvault_model: "Molecule Studio",
  chemvault_molecule: "ChemVault Molecule",
  chemvault_notif: "Notifications",
  chemvault_user: "User Center",
  "uom-su-mail-system": "University of Manchester Student Representative Mail System",
  dashboard: "Dashboard",
  docs: "Docs",
  extract: "Extract",
  file: "Files",
  molecule: "Molecule",
  model: "Molecule Studio",
  main_admin: "Main Admin",
  main_admin_forms: "Main Forms Admin",
  main_admin_leads: "Main Leads Admin",
  forms: "Forms",
  leads: "Leads",
  compliance: "Compliance",
  notif: "Notifications",
  plan: "Plan",
  profile: "Profile",
  security: "Security",
};

const categoryServiceMap: Record<string, string> = {
  admin: "chemvault_admin",
  main_admin: "chemvault_main_admin",
  docs: "chemvault_docs",
  file: "chemvault_file",
  model: "chemvault_model",
};

const uomMailSystemPermission = "service:uom-su-mail-system:access";
const uomMailSystemFullAccessPermission = "feature:uom-su-mail-system:full_access";

function lookup<T>(labels: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : undefined;
}

export function getCategoryDisplay(category: string): CategoryDisplay {
  return lookup(categories, category) || {
    label: titleCase(category),
    description: "Custom permission category.",
    order: 200,
  };
}

export function sortPermissionCategories([left]: [string, PermissionDefinition[]], [right]: [string, PermissionDefinition[]]) {
  const leftDisplay = getCategoryDisplay(left);
  const rightDisplay = getCategoryDisplay(right);
  return leftDisplay.order - rightDisplay.order || leftDisplay.label.localeCompare(rightDisplay.label);
}

export function getPermissionDisplay(permission: PermissionDefinition): PermissionDisplay {
  const category = getCategoryDisplay(permission.category);
  const [area, resource = "", action = "access", extra = ""] = permission.key.split(":");
  if (permission.key.split(":").length === 2 && ["file", "docs", "model", "api"].includes(area)) {
    const title = toActionName(resource) + " " + toResourceName(area);
    return {
      title,
      summary: cleanDescription(permission) || "Controls this action after the required access checks.",
      categoryLabel: category.label, categoryDescription: category.description,
    };
  }
  const resourceName = toResourceName(resource || area);
  const actionName = toActionName(extra ? `${action}_${extra}` : action);
  const description = cleanDescription(permission);

  if (permission.key === "codex.access") {
    return {
      title: "OpenAI Codex SSO",
      summary: description || "Requires a separate grant and a single verified ChemVault mailbox. OpenAI controls workspace membership.",
      categoryLabel: category.label,
      categoryDescription: category.description,
    };
  }
  if (permission.key === qtmPermission) {
    return {
      title: "QTM Workspace",
      summary: description || "Personal access to the QTM workspace for the designated account only.",
      categoryLabel: category.label,
      categoryDescription: category.description,
    };
  }
  if (permission.key === uomMailSystemFullAccessPermission) {
    return {
      title: "Full service access",
      summary: description || "Available by default after service entry is allowed. Deny blocks the principal workspace and archive operations; Allow restores full service access.",
      categoryLabel: category.label,
      categoryDescription: category.description,
    };
  }

  if (area === "service" && /^service:[a-z0-9_-]+:access$/.test(permission.key)) {
    return {
      title: `Access ${resourceName}`,
      summary: description || `Lets the user enter ${resourceName}. Other page and feature permissions under this service are unusable without this access.`,
      categoryLabel: category.label,
      categoryDescription: category.description,
    };
  }

  if (area === "page") {
    return {
      title: `${actionName} ${resourceName} page`,
      summary: description || `Lets the user ${actionName.toLowerCase()} the ${resourceName} page after the required service access is also allowed.`,
      categoryLabel: category.label,
      categoryDescription: category.description,
    };
  }

  if (area === "admin") {
    return {
      title: `${actionName} ${resourceName}`,
      summary: description || `Allows administrative ${resourceName.toLowerCase()} ${actionName.toLowerCase()} actions after Admin Console access is allowed.`,
      categoryLabel: category.label,
      categoryDescription: category.description,
    };
  }

  if (area === "api" && resource === "key") {
    return {
      title: `${actionName} API keys`,
      summary: description || `Allows the user to ${actionName.toLowerCase()} API keys.`,
      categoryLabel: category.label,
      categoryDescription: category.description,
    };
  }

  return {
    title: permission.name.trim() || `${actionName} ${resourceName}`,
    summary: description || "This rule applies where an application checks the permission key.",
    categoryLabel: category.label,
    categoryDescription: category.description,
  };
}

export function getPermissionDependency(permission: PermissionDefinition): PermissionDependency | null {
  const [area, resource = ""] = permission.key.split(":");
  if (permission.key === uomMailSystemFullAccessPermission) {
    return {
      serviceKey: "uom-su-mail-system",
      permissionKey: uomMailSystemPermission,
      label: toResourceName("uom-su-mail-system"),
    };
  }
  if (area === "service") return null;

  const serviceKey =
    area === "page"
      ? lookup(pageServiceMap, resource)
      : lookup(categoryServiceMap, permission.category) || lookup(categoryServiceMap, area) || null;
  if (!serviceKey) return null;

  return {
    serviceKey,
    permissionKey: `service:${serviceKey}:access`,
    label: toResourceName(serviceKey),
  };
}

export function permissionSearchText(permission: PermissionDefinition): string {
  const display = getPermissionDisplay(permission);
  return `${permission.key} ${permission.name} ${permission.description || ""} ${display.title} ${display.summary} ${display.categoryLabel}`;
}

function toActionName(value: string): string {
  return lookup(actionLabels, value) || titleCase(value);
}

function toResourceName(value: string): string {
  const label = lookup(resourceLabels, value);
  if (label) return label;
  const cleaned = value.replace(/^chemvault_/, "ChemVault ");
  return titleCase(cleaned);
}

function cleanDescription(permission: PermissionDefinition): string | null {
  const description = permission.description?.trim();
  if (!description) return null;
  const escapedKey = permission.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`^Allows\\s+${escapedKey}\\.?$`, "i").test(description)) return null;
  if (/^Allows\s+[a-z]+:[a-z0-9_:-]+\.?$/i.test(description)) return null;
  return description;
}

function titleCase(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\bapi\b/gi, "API")
    .replace(/\bid\b/gi, "ID")
    .replace(/\bchemvault\b/gi, "ChemVault")
    .replace(/\bdocs\b/gi, "Docs")
    .replace(/\bnotif\b/gi, "Notif")
    .replace(/\b\w/g, (match) => match.toUpperCase());
}
