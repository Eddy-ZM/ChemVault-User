import { ArrowRight, KeyRound, Network, UserRound } from "lucide-react";
import { Link, Navigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { PublicPage } from "../components/Suite";

export function Landing() {
  const { user, loading } = useAuth();
  if (!loading && user) return <Navigate to="/dashboard" replace />;

  return (
    <PublicPage className="gateway">
      <section className="gateway-panel">
        <div className="gateway-copy">
          <p className="label">User Center</p>
          <h1>Your ChemVault account</h1>
          <p>Manage your profile, sign-in methods and access to ChemVault services.</p>
          <div className="flex flex-wrap gap-3">
            <Link className="primary-button" to="/login">
              Sign in <ArrowRight size={17} />
            </Link>
            <Link className="secondary-button" to="/register">Create account</Link>
          </div>
        </div>
        <div className="gateway-links">
          {[
            { icon: UserRound, target: "/settings/profile", title: "Profile", text: "Update your name, institution and research interests." },
            { icon: KeyRound, target: "/settings/security", title: "Security", text: "Change your password or manage linked accounts." },
            { icon: Network, target: "/services", title: "Connected services", text: "Check access to products and set up ChemVault Mail." },
          ].map(({ icon: Icon, target, title, text }) => (
            <Link key={target} to={`/login?returnTo=${encodeURIComponent(target)}`}>
              <Icon size={22} />
              <div><h2>{title}</h2><p>{text}</p></div>
              <ArrowRight size={17} />
            </Link>
          ))}
        </div>
      </section>
      <p className="account-notice">
        The <a href="https://chemvault.science/workbench" data-cv-link="main" data-cv-path="/workbench">molecular workbench</a> saves
        workspaces in your browser. Signing in does not move them to your account.
      </p>
    </PublicPage>
  );
}
