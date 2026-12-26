import { Fragment, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import "../styles/admin-mail.css";

// Prefer natural delimiters when an address needs two lines. A wbr leaves the copied value intact.
export function MailAddress({ value }: { value: string }) {
  const [local, domain] = value.split("@");
  if (!domain) return <>{value}</>;
  return <>{local.split(/(?<=[._+-])/).map((part, index) => (
    <Fragment key={index}>{part}<wbr /></Fragment>
  ))}@{domain}</>;
}

export function AdminMailHeader({ action }: { action?: ReactNode }) {
  return (
    <header className="mail-header">
      <div className="section-heading"><h1>Mail</h1>{action}</div>
      <nav aria-label="Mail administration">
        <NavLink to="/admin/mail" end>Mailboxes</NavLink>
        <NavLink to="/admin/mail-sync" end>Mail sync</NavLink>
      </nav>
    </header>
  );
}

export function MailLoadError({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="alert-error mail-message" role="alert">
      <p>{error}</p>
      <button type="button" className="secondary-button" onClick={retry}>Retry</button>
    </div>
  );
}
