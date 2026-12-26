import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Copy, Ellipsis, KeyRound,
  Mail, Pencil, RotateCcw, Search, SlidersHorizontal, Trash2, UserPlus,
} from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { AddUserDialog, AssignUserMailbox, DeleteUserDialog, EditUserDialog } from "../components/AdminUserDialogs";
import { useToast } from "../components/Toast";
import { EmptyState, LoadingBlock, StatusBadge } from "../components/UiPrimitives";
import {
  accountRestrictions, accountRoles, accountState, allStatuses, blankFilters, createUserListHistory,
  initialUserFilters, listingQuery, pageSize, roleLabel, systemRoles,
  type UserFilters, type UserListSnapshot,
} from "../lib/adminUserList";
import { ApiClientError, apiRequest } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { User } from "../lib/types";
import "../styles/admin-users.css";

const history = createUserListHistory();
type UserDialog = { mode: "create" } | { mode: "edit" | "mail" | "delete"; target: User };
interface DirectoryPage {
  users: User[];
  page: number;
  pageSize: number;
  total: number;
}

function Address({ email }: { email: string }) {
  const { notify } = useToast();
  async function copy() {
    try {
      await navigator.clipboard.writeText(email);
      notify({ title: "Email address copied", tone: "success" });
    } catch {
      notify({ title: "Copy this email address", description: email, tone: "info" });
    }
  }
  return <button className="user-copy" type="button" onClick={copy} aria-label={"Copy " + email} title={email}>
    <span>{email}</span><Copy size={13} aria-hidden />
  </button>;
}

interface RowProps {
  actor: User;
  user: User;
  entry: string;
  remember: (focus: string) => void;
  open: (dialog: UserDialog) => void;
}

function UserRow({ actor, user, entry, remember, open }: RowProps) {
  const rules = accountRestrictions(actor, user);
  const path = "/admin/users/" + encodeURIComponent(user.id);
  const [menu, setMenu] = useState<"above" | "below" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const actions = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') || []);
  useLayoutEffect(() => {
    if (menu) actions()[0]?.focus({ preventScroll: true });
  }, [menu]);

  function show() {
    const rect = trigger.current!.getBoundingClientRect();
    setMenu(rect.bottom + 250 > window.innerHeight && rect.top > window.innerHeight - rect.bottom ? "above" : "below");
  }
  function close() {
    setMenu(null);
    trigger.current?.focus({ preventScroll: true });
  }
  function move(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const items = actions();
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
        (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    }
  }

  return <tr>
    <td className="user-identity">
      <Link className="user-name" to={path} state={{ userListKey: entry }}
        data-list-focus={user.id + ":details"} onClick={() => remember(user.id + ":details")}>
        {user.name}
      </Link>
      {actor.id === user.id && <small> · You</small>}
      <Address email={user.email} />
    </td>
    <td data-label="Account role">{roleLabel(user.role)}</td>
    <td data-label="System role">{roleLabel(user.systemRole)}</td>
    <td data-label="Status" className="user-state">
      <StatusBadge value={accountState(user)} />
    </td>
    <td data-label="Mailbox" className="user-mail">
      {user.mailAddress ? <div>
        <Address email={user.mailAddress} />
        {user.mailCount && user.mailCount > 1 ? <small>{user.mailCount} mailboxes</small> : null}
      </div> : <span>{accountState(user) === "deleted" ? "Not applicable" : "Unassigned"}</span>}
    </td>
    <td className="user-actions">
      <div className="user-row-tools">
        <button className="secondary-button" type="button" disabled={!rules.canEdit} title={rules.reason || "Edit account"}
          data-list-focus={user.id + ":edit"} aria-label={"Edit account for " + user.name}
          onClick={() => open({ mode: "edit", target: user })}>
          <Pencil size={14} aria-hidden /> Edit
        </button>
        <div className="user-actions-menu" onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setMenu(null);
        }}>
          <button ref={trigger} type="button" className="icon-button" title="More actions"
            data-list-focus={user.id + ":more"} aria-label={"More actions for " + user.name}
            aria-haspopup="menu" aria-expanded={Boolean(menu)}
            onClick={() => menu ? close() : show()}
            onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); show(); } }}>
            <Ellipsis size={18} aria-hidden />
          </button>
          {menu && <div ref={list} className={"user-menu-items " + menu} role="menu" aria-label={user.name}
            onKeyDown={move}>
            {rules.reason && <p className="inline-help">{rules.reason}</p>}
            <Link to={path + "/permissions"} role="menuitem" tabIndex={-1} state={{ userListKey: entry }}
              onClick={() => { remember(user.id + ":more"); close(); }}>
              <KeyRound size={15} aria-hidden />Permissions
            </Link>
            {user.mailAddress
              ? <Link to="/admin/mail" role="menuitem" tabIndex={-1} state={{ userId: user.id, userListKey: entry }}
                  onClick={() => { remember(user.id + ":more"); close(); }}>
                  <Mail size={15} aria-hidden />Manage mail
                </Link>
              : <button type="button" disabled={!rules.canAssign} role="menuitem" tabIndex={-1}
                  onClick={() => { close(); open({ mode: "mail", target: user }); }}>
                  <Mail size={15} aria-hidden />Assign mailbox
                </button>}
            <button className="user-remove" type="button" disabled={!rules.canDelete} role="menuitem" tabIndex={-1}
              onClick={() => { close(); open({ mode: "delete", target: user }); }}>
              <Trash2 size={15} aria-hidden />{rules.pending ? "Force local removal" : "Delete user"}
            </button>
          </div>}
        </div>
      </div>
    </td>
  </tr>;
}

export function UserManagement() {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return <LoadingBlock label="Checking administrator…" />;
  const entry = typeof location.state?.userListKey === "string" ? location.state.userListKey : location.key;
  return <UserDirectory key={JSON.stringify([user.id, entry])} actor={user} entry={entry} />;
}

function UserDirectory({ actor, entry }: { actor: User; entry: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { notify } = useToast();
  const root = useRef<HTMLElement>(null);
  const [initial] = useState(() => history.get(actor.id, entry));
  const restore = useRef<UserListSnapshot | undefined>(initial);
  const [filters, setFilters] = useState(() => initial?.filters || initialUserFilters(location.search));
  const [filtersOpen, setFiltersOpen] = useState(initial?.filtersOpen ?? Boolean(location.search));
  const [page, setPage] = useState(initial?.page || 1);
  const [dialog, setDialog] = useState<UserDialog | null>(null);
  const [requestedEdit, setRequestedEdit] = useState(() =>
    typeof location.state?.editUserId === "string" ? location.state.editUserId as string : "");
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data?: DirectoryPage; error?: string }>();
  const debounce = useRef(false);
  const query = listingQuery(filters, page);
  const key = refresh + ":" + query;
  const current = loaded?.key === key ? loaded : null;
  const data = current?.data;
  const filtered = Object.values(filters).some(Boolean);
  const filterCount = [filters.role, filters.systemRole, filters.status || filters.excludeDeleted, filters.mail].filter(Boolean).length;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const result = await apiRequest<DirectoryPage>("/api/admin/users?" + query, { signal });
        if (signal.aborted) return;
        if (!Array.isArray(result?.users) || result.page !== page || result.pageSize !== pageSize ||
          !Number.isSafeInteger(result.total) || result.total < 0) {
          throw new Error("Could not verify the returned user page.");
        }
        const last = Math.max(1, Math.ceil(result.total / pageSize));
        if (page > last) { setPage(last); return; }
        setLoaded({ key, data: result });
      } catch (err) {
        if (!signal.aborted) setLoaded({ key, error: err instanceof ApiClientError ? err.message : "Users could not be loaded. Check your connection and retry." });
      }
    }, debounce.current ? 240 : 0);
    debounce.current = false;
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [key, query, page]);

  // An explicit Edit link in the detail view can point outside the current
  // filter or page. Fetch that exact ID, regardless of the visible rows.
  useEffect(() => {
    if (!requestedEdit) return;
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<{ user: User }>("/api/admin/users/" + encodeURIComponent(requestedEdit), { signal })
      .then((result) => {
        if (signal.aborted) return;
        if (result?.user?.id !== requestedEdit) throw new Error("The requested user could not be verified.");
        setDialog({ mode: "edit", target: result.user });
      })
      .catch((error) => {
        if (!signal.aborted) notify({ title: "Cannot open this account", tone: "error",
          description: error instanceof ApiClientError ? error.message : "Return to the user overview and try again." });
      })
      .finally(() => {
        if (!signal.aborted) {
          setRequestedEdit("");
          navigate(location.pathname, { replace: true, state: { userListKey: entry }, preventScrollReset: true });
        }
      });
    return () => controller.abort();
  }, [requestedEdit, entry, location.pathname, navigate, notify]);

  useLayoutEffect(() => {
    if (!data || !restore.current || dialog || requestedEdit) return;
    const snapshot = restore.current;
    const frame = requestAnimationFrame(() => {
      const items = root.current?.querySelectorAll<HTMLElement>("[data-list-focus]") || [];
      const focus = Array.from(items).find((item) => item.dataset.listFocus === snapshot.focus);
      (focus || root.current?.querySelector("input"))?.focus({ preventScroll: true });
      window.scrollTo(0, focus ? snapshot.y : 0);
      restore.current = undefined;
    });
    return () => cancelAnimationFrame(frame);
  }, [data, dialog, requestedEdit]);

  function remember(focus: string) {
    history.save(actor.id, entry, { filters, page, y: window.scrollY, focus, filtersOpen });
  }
  function filter(change: Partial<UserFilters>, delay = false) {
    debounce.current = delay;
    restore.current = undefined;
    setPage(1);
    setFilters((value) => ({ ...value, ...change }));
    if (location.search && !requestedEdit) {
      navigate(location.pathname, { replace: true, state: { userListKey: entry }, preventScrollReset: true });
    }
  }
  function goToPage(next: number) {
    debounce.current = false;
    setPage(next);
    restore.current = undefined;
    window.scrollTo(0, 0);
  }
  function saved() {
    if (dialog) {
      const focus = dialog.mode === "create" ? "add" : dialog.target.id + (dialog.mode === "edit" ? ":edit" : ":more");
      restore.current = { filters, page, y: window.scrollY, focus };
    }
    setDialog(null);
    setRefresh((version) => version + 1);
  }
  const props = { actor, onClose: () => setDialog(null), onSaved: saved };
  const start = (page - 1) * pageSize;
  const lastPage = data ? Math.ceil(data.total / pageSize) : 0;
  const resetFilters = () => filter(blankFilters);

  return <section ref={root} className="page-section admin-users">
    <div className="section-heading">
      <h1>Users</h1>
      <div className="user-heading-actions">
        <button className="secondary-button" type="button" onClick={resetFilters} disabled={!filtered && page === 1}>
          <RotateCcw size={15} aria-hidden />Reset filters
        </button>
        <button className="primary-button" type="button" data-list-focus="add" onClick={() => setDialog({ mode: "create" })} disabled={Boolean(requestedEdit)}>
          <UserPlus size={16} aria-hidden />Add user
        </button>
      </div>
    </div>
    <div className="user-directory">
      <div className="user-filters" role="search" aria-label="Filter users">
        <label>Search
          <span className="user-search"><Search size={16} aria-hidden />
            <input type="search" aria-label="Search users" placeholder="Name or email" value={filters.q}
              autoComplete="off" onChange={(event) => filter({ q: event.target.value }, true)} />
          </span>
        </label>
        <button type="button" className="secondary-button user-filter-toggle" aria-expanded={filtersOpen}
          aria-controls="user-filter-options" onClick={() => setFiltersOpen(!filtersOpen)}>
          <SlidersHorizontal size={15} aria-hidden />Filters{filterCount ? " (" + filterCount + ")" : ""}
        </button>
        <div id="user-filter-options" className={"user-filter-options" + (filtersOpen ? " is-open" : "")}>
          <label>Account role
            <select value={filters.role} onChange={(event) => filter({ role: event.target.value })}>
              <option value="">All</option>
              {accountRoles.map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}
            </select>
          </label>
          <label>System role
            <select value={filters.systemRole} onChange={(event) => filter({ systemRole: event.target.value })}>
              <option value="">All</option>
              {systemRoles.map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}
            </select>
          </label>
          <label>Status
            <select value={filters.excludeDeleted && !filters.status ? "current" : filters.status}
              onChange={({ target: { value } }) => filter({
                status: value === "current" ? "" : value, excludeDeleted: value === "current",
                ...(value === "deleted" ? { mail: "" } : {}),
              })}>
              <option value="">All</option>
              <option value="current">Not deleted</option>
              {allStatuses.map((status) => <option key={status} value={status}>{roleLabel(status)}</option>)}
            </select>
          </label>
          <label>Mailbox
            <select value={filters.mail} onChange={({ target: { value } }) =>
              filter({ mail: value, ...(value && filters.status === "deleted" ? { status: "" } : {}) })}>
              <option value="">All</option>
              <option value="assigned">Assigned</option>
              <option value="unassigned">Unassigned</option>
            </select>
          </label>
        </div>
      </div>
      {filters.mail && <p className="user-filter-note inline-help">Mailbox filters exclude deleted accounts and mailboxes.</p>}
      {requestedEdit ? <LoadingBlock label="Checking account…" /> :
        !current ? <LoadingBlock label="Loading users…" /> :
        current.error ? <div className="user-load-error alert-error" role="alert">
          {current.error}
          <button type="button" className="secondary-button" onClick={() => setRefresh((v) => v + 1)}>Retry</button>
        </div> :
        data && data.users.length ? <>
          <div className="user-list-tools">
            <p role="status">{start + 1}–{start + data.users.length} of {data.total} {data.total === 1 ? "user" : "users"}
              {page === lastPage && <span> · End of results</span>}
            </p>
            {lastPage > 1 && <nav aria-label="User pages">
              <button type="button" aria-label="First page" disabled={page === 1} onClick={() => goToPage(1)}><ChevronsLeft size={17} /></button>
              <button type="button" aria-label="Previous page" disabled={page === 1} onClick={() => goToPage(page - 1)}><ChevronLeft size={17} /></button>
              <span>Page {page} of {lastPage}</span>
              <button type="button" aria-label="Next page" disabled={page === lastPage} onClick={() => goToPage(page + 1)}><ChevronRight size={17} /></button>
              <button type="button" aria-label="Last page" disabled={page === lastPage} onClick={() => goToPage(lastPage)}><ChevronsRight size={17} /></button>
            </nav>}
          </div>
          <table className="user-table" aria-label="Users">
            <thead><tr><th>User</th><th>Account role</th><th>System role</th><th>Status</th><th>Mailbox</th><th>Actions</th></tr></thead>
            <tbody>{data.users.map((user) => <UserRow key={user.id} actor={actor} user={user} entry={entry}
              remember={remember} open={setDialog} />)}</tbody>
          </table>
          {lastPage > 1 && <div className="user-list-end">
            <button type="button" onClick={() => { window.scrollTo(0, 0); root.current?.querySelector("input")?.focus({ preventScroll: true }); }}>
              Back to filters
            </button>
            {page < lastPage && <button type="button" onClick={() => goToPage(page + 1)}>Show next {Math.min(pageSize, data.total - start - data.users.length)}</button>}
          </div>}
        </> :
        <EmptyState title={filtered ? "No matching users" : "No users yet"}
          description={filtered ? "Try a different name, email or filter." : "New accounts will appear here."}
          action={filtered ? <button type="button" className="secondary-button" onClick={resetFilters}>Clear filters</button> : undefined} />}
    </div>
    {dialog?.mode === "create" && <AddUserDialog {...props} />}
    {dialog?.mode === "edit" && <EditUserDialog {...props} target={dialog.target} />}
    {dialog?.mode === "mail" && <AssignUserMailbox {...props} target={dialog.target} />}
    {dialog?.mode === "delete" && <DeleteUserDialog {...props} target={dialog.target} />}
  </section>;
}
