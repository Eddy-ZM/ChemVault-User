import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, RefreshCw, Trash2 } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { apiRequest, ApiClientError } from "../lib/api";
import { accountRestrictions, reviewedUser } from "../lib/adminUserList";
import { formatUtc } from "../lib/adminAudit";
import { useAuth } from "../lib/auth";
import { useUnsavedChanges } from "../lib/useUnsavedChanges";
import { useManagedUser } from "../components/ManagedUser";
import { useToast } from "../components/Toast";
import { ConfirmDialog } from "../components/Modal";
import { AuditList } from "../components/AuditList";
import { StatusBadge } from "../components/UiPrimitives";
import { catalogRows, EffectiveResult, isBlocked, useAccessFilter } from "../components/EffectiveAccess";
import { permissionRows } from "../lib/adminAccess";

interface DeleteUserResponse {
  ok: boolean;
  pending: boolean;
  forcedLocalDeletion?: boolean;
}

export function UserDetail() {
  const { user: actor } = useAuth();
  const { detail, access, reload, accept, base, listState } = useManagedUser();
  const { user, usage, mailAccount, lifecycleJob } = detail;
  const { notify } = useToast();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<"delete" | "retry" | null>(null);
  const [busy, setBusy] = useState(false);
  const [depart, setDepart] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const restrictions = accountRestrictions(actor!, user);
  const { pending } = restrictions;
  useUnsavedChanges(false, busy);
  useEffect(() => {
    if (depart && !busy) navigate("/admin/users", { state: listState, replace: true });
  }, [depart, busy, navigate, listState]);

  async function run(action: "delete" | "retry" | "refresh") {
    if (inFlight.current || (action !== "refresh" && (!restrictions.canDelete || confirm !== action))) return;
    inFlight.current = true;
    setBusy(true);
    try {
      if (action === "delete") {
        const result = await apiRequest<DeleteUserResponse>("/api" + base, {
          method: "DELETE", body: JSON.stringify(reviewedUser(user)),
        });
        if (result.pending) {
          notify({ title: "Deletion pending", description: "The account is blocked while services complete cleanup.", tone: "warning" });
        } else if (result.ok) {
          notify({ title: result.forcedLocalDeletion ? "Local account removed" : "User deleted", tone: "warning" });
          setDepart(true);
          return;
        } else throw new Error("Unknown deletion result");
      }
      if (action === "retry" && pending && lifecycleJob?.status === "failed") {
        const result = await apiRequest<{ ok: boolean }>("/api/admin/lifecycle/" + encodeURIComponent(lifecycleJob.id), { method: "POST", body: JSON.stringify(reviewedUser(user)) });
        if (result.ok) {
          notify({ title: "Deletion completed", description: "All required services confirmed deletion.", tone: "success" });
          setDepart(true);
          return;
        }
        notify({ title: "Deletion is still pending", tone: "warning" });
      }
      accept(await reload());
      setError("");
      if (action === "refresh") notify({ title: "Account refreshed", tone: "success" });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Could not verify this account. Check your connection.");
    } finally {
      setConfirm(null);
      setBusy(false);
      inFlight.current = false;
    }
  }

  const pages = useMemo(() => catalogRows(access, access, "pages"), [access]);
  const exceptions = useMemo(() => permissionRows(access, access, []).filter((row) => row.level === "mixed").length, [access]);
  const { controls, visible } = useAccessFilter(pages, "pages", false);
  const blocked = pages.filter((row) => isBlocked(row.outcome)).length;
  const [showAll, setShowAll] = useState(false);
  const latest = Array.isArray(detail.auditLogs) ? detail.auditLogs.slice(0, 4) : undefined;
  const assignments = detail.mailCount ?? (mailAccount ? 1 : 0);
  const retry = confirm === "retry";

  return (
    <>
      <div className="admin-section-title">
        <div><h2>Account overview</h2><p>Joined {formatUtc(user.createdAt)} · Last sign-in {user.lastLoginAt ? formatUtc(user.lastLoginAt) : "not recorded"}</p></div>
        <div className="admin-inline">
          <button type="button" className="secondary-button" onClick={() => void run("refresh")} disabled={busy}>
            <RefreshCw size={15} className={busy ? "animate-spin" : ""} /> Refresh
          </button>
          {restrictions.canEdit && !error && !busy &&
            <Link to="/admin/users" state={{ ...listState, editUserId: user.id }} className="secondary-button">Edit roles and status</Link>}
        </div>
      </div>
      {error && <p className="admin-notice danger" role="alert">{error} Refresh before trying another action.</p>}
      {restrictions.reason && !pending && <p className="admin-notice">{restrictions.reason}</p>}
      {pending && <div className="admin-notice">
        <div><strong>Account deletion pending</strong><p>Sign-in and service access are blocked until cleanup finishes.</p>
          {lifecycleJob && <div className="admin-inline">{lifecycleJob.services.filter(Boolean).map((item, i) =>
            <span key={i}>{item.service} <StatusBadge value={item.status} /></span>)}</div>}
        </div>
        {lifecycleJob?.status === "failed" && restrictions.canDelete &&
          <button className="secondary-button" type="button" disabled={busy || !!error} onClick={() => setConfirm("retry")}>Retry cleanup</button>}
      </div>}

      <div className="admin-panel account-facts">
        <div>
          <h3>Identity</h3>
          <p>{user.institution || "No institution recorded"}</p>
          <p>Source · {user.source.replace(/_/g, " ")}</p>
        </div>
        <div>
          {detail.canViewMail ? <Link className="admin-link" to="/admin/mail" state={{ ...listState, userId: user.id }}>Mailboxes ({assignments}) <ArrowRight size={14} /></Link>
            : <h3>Mailboxes ({assignments})</h3>}
          {!detail.canViewMail ? <p>Mail administration access is required to see mailbox details.</p> : mailAccount ? <>
            <p>{mailAccount.mailAddress}</p>
            <p>{mailAccount.mailRole.replace(/_/g, " ")} · {mailAccount.mailStatus} · {mailAccount.mailboxQuotaMb} MB</p>
            {mailAccount.aliases.length > 0 && <p>Aliases · {mailAccount.aliases.join(", ")}</p>}
          </> : <p>No mailbox assigned</p>}
          <small>ChemVault Mail decides runtime access by Mail role.</small>
        </div>
        <div>
          <h3>Usage</h3>
          <p>{usage.storageUsedMb.toLocaleString()} MB storage · {usage.aiExtractionCreditsUsed.toLocaleString()} extraction credits</p>
          <p>{usage.apiRequestsThisMonth.toLocaleString()} API requests</p>
        </div>
      </div>
      <div className="admin-panel">
        <div className="admin-section-title">
          <div><h2>Effective access</h2><p>Policy results · {blocked} blocked {blocked === 1 ? "page" : "pages"} · {exceptions} mixed {exceptions === 1 ? "group" : "groups"} · {access.permissions.length} direct {access.permissions.length === 1 ? "rule" : "rules"}</p></div>
          <div className="admin-inline">
            <Link className="admin-link" to={base + "/services"} state={listState}>Service overrides ({access.serviceAccess.length})</Link>
            <Link className="admin-link" to={base + "/pages"} state={listState}>Page overrides ({access.pageAccess.length})</Link>
          </div>
        </div>
        {controls}
        {(showAll ? visible : visible.slice(0, 3)).map((row) =>
          <div key={row.key} className="access-row summary-row" data-access-key={row.key}>
            <div className="access-name"><strong>{row.name}</strong><small>{row.category}</small></div>
            <EffectiveResult row={row} data={access} scope="overview" expanded />
            <Link className="admin-link" state={listState} to={base + "/permissions?group=" + encodeURIComponent(row.key)}>
              Review permissions <ArrowRight size={14} />
            </Link>
          </div>)}
        {visible.length > 3 && <button className="admin-link show-more" type="button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show fewer pages" : "Show all " + visible.length + " matching pages"}
        </button>}
      </div>
      {detail.canViewAudit && <div className="admin-panel">
        <div className="admin-section-title"><h2>Recent audit events</h2>
          <Link className="admin-link" state={listState} to={base + "/audit"}>View history <ArrowRight size={14} /></Link>
        </div>
        <AuditList logs={latest} userListKey={listState.userListKey} />
      </div>}
      {restrictions.canDelete && <details className="admin-panel account-danger">
        <summary>Danger zone</summary>
        <p>{pending ? "Local removal cannot confirm cleanup in other services." : "Deletion revokes sessions and starts cleanup across connected services."}</p>
        <button className="danger-button" type="button" onClick={() => setConfirm("delete")} disabled={busy || !!error}>
          <Trash2 size={15} /> {pending ? "Force local removal" : "Delete user"}
        </button>
      </details>}
      <ConfirmDialog open={!!confirm} busy={busy} tone="danger"
        title={retry ? "Retry deletion?" : pending ? "Force local removal?" : "Delete this user?"}
        description={user.name + " · " + user.email + ". " + (retry
          ? "Retry cleanup across all connected services. The account will be removed when all services confirm deletion."
          : pending ? "Remove the blocked local account even if other services have not confirmed cleanup. Remote data may remain."
          : "Revoke sessions and request deletion across services. The account stays blocked if cleanup is incomplete. A deletion audit record is retained.")}
        confirmLabel={retry ? "Retry deletion" : pending ? "Remove local account" : "Delete user"}
        onCancel={() => setConfirm(null)} onConfirm={() => { if (confirm) void run(confirm); }} />
    </>
  );
}
