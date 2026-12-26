import { createElement, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { UserSystemFooter } from "./UserSystemFooter";

export function SuiteProducts() {
  return createElement("cv-products", { site: "user" });
}

export function SuiteHelp() {
  return createElement("cv-tools", { site: "user", "help-only": "" });
}

export function PublicPage({ children, next = "", className = "" }: {
  children: ReactNode;
  next?: string;
  className?: string;
}) {
  const { user, loading } = useAuth();
  const { pathname } = useLocation();
  const signingIn = pathname === "/login";

  return (
    <div className="public-page">
      <header className="cv-bar account-bar">
        <SuiteProducts />
        <nav className="account-actions" aria-label="Account">
          <SuiteHelp />
          {loading ? <span aria-hidden="true" className="account-action-space" /> : (user ? (
            <Link className="secondary-button" to="/dashboard">Overview</Link>
          ) : (
            <Link className="secondary-button" to={(signingIn ? "/register" : "/login") + next}>
              {signingIn ? "Register" : "Sign in"}
            </Link>
          ))}
        </nav>
      </header>
      <main id="main" tabIndex={-1} className={className}>{children}</main>
      <UserSystemFooter />
    </div>
  );
}
