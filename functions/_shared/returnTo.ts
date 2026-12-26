const allowedProductionHosts = new Set([
  "user.chemvault.science",
  "app.chemvault.science",
  "file.chemvault.science",
  "files.chemvault.science",
  "files-staging.chemvault.science",
  "docs.chemvault.science",
  "model.chemvault.science",
  "molecule.chemvault.science",
  "notif.chemvault.science",
  "lab.chemvault.science",
  "mailsys.uomsu.chemvault.science",
  "chemvault.science",
]);

// Only the public Notifications views initiate sign-in. Keep the new origin out
// of the host-wide list so additional paths, searches and fragments stay private.
const notificationDestinations = new Set([
  "https://notify.chemvault.science/",
  "https://notify.chemvault.science/notifications",
  "https://notify.chemvault.science/updates",
  "https://notify.chemvault.science/settings/notifications",
  "https://notify.chemvault.science/conversations",
]);

const allowedLocalHosts = new Set(["localhost", "127.0.0.1"]);
const allowedPagesPreviewSuffixes = [
  ".chemvault-files.pages.dev",
  ".chemvault-user.pages.dev",
  ".chemvault-app.pages.dev",
  ".chemvault-docs.pages.dev",
  ".chemvault-lab.pages.dev",
  ".uom-su-mail-system.pages.dev",
];

export function sanitizeReturnTo(value?: string | null, fallback = "/dashboard"): string {
  if (!value || typeof value !== "string") return fallback;
  // Browser and server use this same policy. Keep account data and ambiguous
  // authority boundaries out of redirects, including after URL normalization.
  if (value !== value.trim() || /[\u0000-\u001f\u007f\\]/.test(value)) return fallback;
  try {
    if (value.startsWith("/")) {
      const base = "https://user.chemvault.science";
      const local = new URL(value, base);
      if (local.origin !== base || value.startsWith("//") || /^\/(?:\/|%2f|%5c)/i.test(local.pathname)) return fallback;
      return value;
    }
    if (!/^https?:\/\/[^/]/i.test(value)) return fallback;
    const url = new URL(value);
    if (url.username || url.password || (url.port && !allowedLocalHosts.has(url.hostname))) return fallback;
    if (notificationDestinations.has(value)) return value;
    if (allowedProductionHosts.has(url.hostname) && url.protocol === "https:") return url.toString();
    if (isAllowedPagesPreviewHost(url.hostname) && url.protocol === "https:") return url.toString();
    if (allowedLocalHosts.has(url.hostname) && (url.protocol === "http:" || url.protocol === "https:")) {
      return url.toString();
    }
  } catch {
    return fallback;
  }

  return fallback;
}

function isAllowedPagesPreviewHost(hostname: string): boolean {
  return allowedPagesPreviewSuffixes.some((suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix));
}

// Only the sign-in start handlers can supply a destination. Error callbacks
// must not carry unverified query parameters or OAuth state into the login URL.
export function redirectToLogin(request: Request, reason: string, returnTo?: string | null): Response {
  const url = new URL("/login", request.url);
  url.searchParams.set("sso", reason);
  const next = sanitizeReturnTo(returnTo);
  if (next !== "/dashboard") url.searchParams.set("returnTo", next);
  return Response.redirect(url.toString(), 302);
}
