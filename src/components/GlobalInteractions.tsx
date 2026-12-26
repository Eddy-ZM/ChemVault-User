import { useEffect } from "react";
import { useLocation } from "react-router-dom";

const publicTitles: Record<string, string> = {
  "/": "", "/login": "Sign in", "/register": "Create account", "/privacy": "Privacy Policy", "/terms": "Terms of Service",
};
const titles: Record<string, string> = {
  ...publicTitles, "/dashboard": "Account overview", "/settings/profile": "Profile", "/settings/security": "Security",
  "/settings/plan": "Plan and usage", "/services": "Connected services", "/onboarding/mail": "ChemVault Mail",
};

export function GlobalInteractions() {
  const { pathname } = useLocation();

  useEffect(() => {
    const pageTitle = titles[pathname] ?? (pathname.startsWith("/admin") ? "Administration" : "");
    document.title = pageTitle ? `${pageTitle} · ChemVault User Center` : "ChemVault User Center";
    // Never expose return targets, user identifiers or OAuth state in metadata.
    const url = "https://user.chemvault.science" + (pathname in publicTitles ? pathname : "/");
    document.querySelector('link[rel="canonical"]')?.setAttribute("href", url);
    document.querySelector('meta[property="og:url"]')?.setAttribute("content", url);
    document.querySelector('meta[property="og:title"]')?.setAttribute("content", document.title);
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <button className="skip-link" type="button" onClick={() => document.getElementById("main")?.focus()}>
      Skip to content
    </button>
  );
}
