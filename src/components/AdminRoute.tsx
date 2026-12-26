import { hasConsoleRole } from "../../functions/_shared/accessPolicy";
import { Suspense } from "react";
import { LoadingBlock } from "./UiPrimitives";
import { ShieldAlert } from "lucide-react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";

export function AdminRoute() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const isAdmin = hasConsoleRole(user?.role, user?.systemRole);

  if (!isAdmin) {
    return (
      <section className="page-section">
        <div className="empty-state">
          <ShieldAlert className="h-8 w-8 text-amber-600" />
          <h1>403 Forbidden</h1>
          <p>This area is limited to ChemVault administrators.</p>
        </div>
      </section>
    );
  }

  const section = pathname.split("/")[2];
  const label: Record<string, string> = {
    users: "Users", permissions: "Permission definitions", audit: "Audit history", mail: "Mail", "mail-sync": "Mail sync",
  };
  return (
    <div className="admin-ui">
      {section && !pathname.startsWith("/admin/users/") && <nav className="admin-breadcrumbs" aria-label="Breadcrumb">
        <Link to="/admin">Admin overview</Link><span aria-hidden="true">/</span>
        {section === "mail-sync" && <><Link to="/admin/mail">Mail</Link><span aria-hidden="true">/</span></>}
        <span aria-current="page">{label[section]}</span>
      </nav>}
      <Suspense fallback={<LoadingBlock label="Loading admin tools…" />}><Outlet /></Suspense>
    </div>
  );
}
