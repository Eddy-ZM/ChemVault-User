import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, RefreshCw } from "lucide-react";
import { Link, NavLink, Outlet, useLocation, useOutletContext, useParams } from "react-router-dom";
import { apiRequest, ApiClientError } from "../lib/api";
import type { AccessSnapshot } from "../lib/adminAccess";
import type { AuditLog, MailAccount, User, UsageResponse } from "../lib/types";
import { LoadingBlock, StatusBadge } from "./UiPrimitives";

interface UserDetailResponse {
  user: User;
  mailAccount: MailAccount | null;
  mailCount: number;
  usage: UsageResponse["summary"];
  auditLogs: AuditLog[];
  canViewAudit: boolean;
  canViewMail: boolean;
  lifecycleJob: {
    id: string;
    status: "running" | "completed" | "failed";
    services: Array<{ service: string; status: string; error?: string }>;
  } | null;
}

export interface ManagedSnapshot {
  detail: UserDetailResponse;
  access: AccessSnapshot;
}

interface UserContext extends ManagedSnapshot {
  base: string;
  listState: { userListKey?: string };
  reload: () => Promise<ManagedSnapshot>;
  accept: (next: ManagedSnapshot) => void;
}

export function useManagedUser() {
  return useOutletContext<UserContext>();
}

export function ManagedUser() {
  const { id } = useParams();
  // The keyed subtree cannot render a previous identity, dialog or draft for a new route.
  return id ? <UserWorkspace key={id} id={id} /> : null;
}

const tabs = [["", "Overview"], ["/permissions", "Permissions"], ["/services", "Services"], ["/pages", "Pages"], ["/audit", "Audit"]];

function UserWorkspace({ id }: { id: string }) {
  const { state } = useLocation();
  const listState = { userListKey: typeof state?.userListKey === "string" ? state.userListKey : undefined };
  const base = "/admin/users/" + encodeURIComponent(id);
  const [snapshot, setSnapshot] = useState<ManagedSnapshot | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const header = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!snapshot || !header.current) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(([entry]) => root.style.setProperty("--managed-height", Math.ceil(entry.target.getBoundingClientRect().height) + "px"));
    observer.observe(header.current);
    return () => { observer.disconnect(); root.style.removeProperty("--managed-height"); };
  }, [snapshot]);
  const pending = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    const [detail, access] = await Promise.all([
      apiRequest<UserDetailResponse>("/api" + base, { signal }),
      apiRequest<AccessSnapshot>("/api" + base + "/permissions", { signal }),
    ]);
    signal.throwIfAborted();
    if (detail?.user?.id !== id || access?.userId !== id || !detail.user.email ||
        access.targetIdentity?.name !== detail.user.name || access.targetIdentity?.email !== detail.user.email ||
        access.targetIdentity?.role !== detail.user.role || access.targetIdentity?.updatedAt !== detail.user.updatedAt ||
        detail.user.systemRole !== access.systemRole || detail.user.status !== access.status ||
        detail.user.globalStatus !== access.globalStatus || !access.revisions || !Array.isArray(access.serviceCatalog)) {
      throw new Error("The account and access records could not be matched. Reload to verify the user.");
    }
    return { detail, access };
  }, [base, id]);

  useEffect(() => {
    let active = true;
    setError("");
    reload().then(
      (data) => { if (active) setSnapshot(data); },
      (err) => {
        if (!active) return;
        setError(err instanceof ApiClientError ? (err.status === 403 ? "You cannot view this account." :
          err.status === 404 ? "This account could not be found." : err.message)
          : err instanceof TypeError ? "The account could not be loaded. Check your connection." : err.message);
      },
    );
    return () => { active = false; pending.current?.abort(); };
  }, [reload, attempt]);

  const back = <Link className="admin-link" to="/admin/users" state={listState}><ArrowLeft size={15} /> Back to users</Link>;
  if (!snapshot) return (
    <section className="page-section">
      <div>{back}</div>
      {error ? <div role="alert" className="settings-panel">
        <h1>Account unavailable</h1><p>{error}</p>
        <div><button type="button" className="secondary-button" onClick={() => setAttempt((n) => n + 1)}><RefreshCw size={15} /> Try again</button></div>
      </div> : <LoadingBlock label="Verifying account and access…" />}
    </section>
  );

  const { user } = snapshot.detail;
  return (
    <section className="page-section managed-user">
      <header ref={header} className="managed-header" data-managed-user={id}>
        <div className="managed-identity">
          <div className="managed-title">
            {back}
            <h1>{user.name || user.email}</h1>
            <p>{user.email}</p>
          </div>
          <button type="button" aria-expanded={expanded} aria-controls="managed-roles" className="secondary-button identity-more" onClick={() => setExpanded(!expanded)}>
            Details <ChevronDown size={14} />
          </button>
          <dl id="managed-roles" className={expanded ? "is-expanded" : ""}>
            <div><dt>Account role</dt><dd><StatusBadge value={user.role} /></dd></div>
            <div><dt>System role</dt><dd><StatusBadge value={user.systemRole} /></dd></div>
            <div><dt>Status</dt><dd><StatusBadge value={user.status} /></dd></div>
            {user.globalStatus !== user.status && <div><dt>Global status</dt><dd><StatusBadge value={user.globalStatus} /></dd></div>}
          </dl>
        </div>
        <nav aria-label="Managed user" className="managed-tabs">
          {tabs.map(([path, label]) => (path !== "/audit" || snapshot.detail.canViewAudit) &&
            <NavLink key={path} end to={base + path} state={listState} onClick={() => setExpanded(false)}>{label}</NavLink>)}
        </nav>
      </header>
      <Outlet context={{ ...snapshot, base, listState, reload, accept: setSnapshot } satisfies UserContext} />
    </section>
  );
}
