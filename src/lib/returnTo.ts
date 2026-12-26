import type { NavigateFunction } from "react-router-dom";

import { sanitizeReturnTo } from "../../functions/_shared/returnTo";

export { sanitizeReturnTo as getSafeReturnTo };

// These labels describe validated destinations. Adding a label cannot permit a redirect.
const products = {
  files: "Files",
  main: "ChemVault",
  docs: "Docs",
  model: "Molecule Studio",
  lab: "Lab",
  notify: "Notifications",
};
const productHosts = new Map<string, keyof typeof products>([
  ["file.chemvault.science", "files"],
  ["files.chemvault.science", "files"],
  ["files-staging.chemvault.science", "files"],
  ["chemvault.science", "main"],
  ["docs.chemvault.science", "docs"],
  ["model.chemvault.science", "model"],
  ["lab.chemvault.science", "lab"],
  ["notif.chemvault.science", "notify"],
  ["notify.chemvault.science", "notify"],
]);

function isRepresentativeMail(hostname: string) {
  return hostname === "mailsys.uomsu.chemvault.science" ||
    hostname === "uom-su-mail-system.pages.dev" ||
    hostname.endsWith(".uom-su-mail-system.pages.dev");
}

export function signInContext(rawValue: string | null | undefined) {
  const returnTo = sanitizeReturnTo(rawValue);
  const normalized = new URL(returnTo, "https://user.chemvault.science");
  const hostname = normalized.hostname;
  if (normalized.origin === "https://user.chemvault.science" &&
      normalized.pathname === "/api/auth/handoff/start" && normalized.searchParams.size === 1 &&
      /^https:\/\/qtm\.ziwenmu\.com\/auth\/callback\?state=[a-zA-Z0-9_-]{43}$/.test(normalized.searchParams.get("returnTo") ?? "")) {
    return { returnTo, productName: "QTM", supportPath: "/pages/feedback?type=account&source=user-login" };
  }
  const preview = hostname.match(/(?:^|\.)chemvault-(files|docs|lab)\.pages\.dev$/)?.[1] as "files" | "docs" | "lab" | undefined;
  const product = productHosts.get(hostname) ?? preview;
  const openAI = /^https:\/\/user\.chemvault\.science\/saml\/openai\/continue\?flow=[\w-]{22}$/.test(returnTo);
  const productName = openAI ? "OpenAI" : product ? products[product] : isRepresentativeMail(hostname) ? "the Student Representative Mail System" : "";
  // Never copy the destination URL, state, user identifiers or query into a ticket.
  const supportPath = "/pages/feedback?type=account&source=user-login" + (product ? "&product=" + product : "");
  return { returnTo, productName, supportPath };
}

export function navigateToReturnTo(returnTo: string, navigate: NavigateFunction) {
  if (returnTo.startsWith("/")) {
    navigate(returnTo, { replace: true });
    return;
  }
  if (shouldUseUserSystemHandoff(returnTo)) {
    window.location.assign(`/api/auth/handoff/start?returnTo=${encodeURIComponent(returnTo)}`);
    return;
  }
  window.location.assign(returnTo);
}

function shouldUseUserSystemHandoff(returnTo: string): boolean {
  try {
    const url = new URL(returnTo);
    if (isRepresentativeMail(url.hostname) && url.protocol === "https:") return true;

    const isLabHost =
      url.hostname === "lab.chemvault.science" ||
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname.endsWith(".chemvault-lab.pages.dev");
    return isLabHost && url.pathname === "/auth/callback";
  } catch {
    return false;
  }
}
