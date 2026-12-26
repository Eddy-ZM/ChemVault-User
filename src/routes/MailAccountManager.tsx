import { useEffect, useState } from "react";
import { Edit3, Plus, Search } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { editableMailStatuses } from "../../functions/_shared/adminMailValidation";
import { AdminMailHeader, MailAddress, MailLoadError } from "../components/AdminMailHeader";
import { AdminMailboxEditor, type DirectoryMailbox, type MailboxOwner } from "../components/AdminMailboxEditor";
import { EmptyState, LoadingBlock, StatusBadge } from "../components/UiPrimitives";
import { useAdminMailQuery } from "../lib/useAdminMailQuery";

interface Directory {
  accounts: DirectoryMailbox[];
  mainAccount?: MailboxOwner | null;
  total?: number;
  canEdit?: boolean;
}

const pageSize = 25;
const roleLabels = { mailbox_admin: "Admin", mailbox_user: "User", mailbox_super: "Super admin" };

export function MailAccountManager() {
  const location = useLocation();
  return <MailDirectory key={location.key} initialUserId={typeof location.state?.userId === "string" ? location.state.userId : ""} />;
}

function MailDirectory({ initialUserId }: { initialUserId: string }) {
  const { state } = useLocation();
  const listState = { userListKey: typeof state?.userListKey === "string" ? state.userListKey : undefined };
  const [userId, setUserId] = useState(initialUserId);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [offset, setOffset] = useState(0);
  const [editor, setEditor] = useState<DirectoryMailbox | "new" | null>(null);
  const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
  if (query.trim()) params.set("q", query.trim());
  if (status) params.set("status", status);
  if (userId) params.set("userId", userId);
  const { data, error, loading, reload } = useAdminMailQuery<Directory>(`/api/admin/mail/accounts?${params}`, "accounts", query ? 200 : 0);
  const total = data?.total;
  const accounts = data?.accounts || [];
  const filtered = !!(query || status);
  const mainAccount = userId && data?.mainAccount?.id === userId ? data.mainAccount : undefined;
  const targetMismatch = userId && data && (!mainAccount || accounts.some((entry) => entry.userId !== userId));
  const cannotAssign = loading || !data || data.canEdit === false || !!targetMismatch || !!mainAccount?.readOnlyReason;

  useEffect(() => {
    if (total !== undefined && offset > 0 && offset >= total) {
      setOffset(Math.max(0, Math.ceil(total / pageSize) - 1) * pageSize);
    }
  }, [offset, total]);

  function filterAccount(id: string) {
    setQuery("");
    setStatus("");
    setOffset(0);
    setUserId(id);
  }

  return (
    <section className="page-section mail-admin">
      <AdminMailHeader action={
        <button type="button" className="primary-button" onClick={() => setEditor("new")} disabled={cannotAssign}>
          <Plus size={16} aria-hidden />Assign mailbox
        </button>
      } />
      <div className="settings-panel mail-directory">
        <div className="mail-filters">
          <label>Search mailboxes
            <span className="mail-search">
              <Search size={16} aria-hidden />
              <input type="search" value={query} placeholder="Name, email or alias"
                onChange={(e) => { setQuery(e.target.value); setOffset(0); }} />
            </span>
          </label>
          <label>Mailbox status
            <select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}>
              <option value="">All statuses</option>
              {editableMailStatuses.map((value) => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}
            </select>
          </label>
          <button type="button" className="secondary-button" disabled={!filtered && !userId} onClick={() => filterAccount("")}>Clear filters</button>
        </div>
        {userId && (
          <div className="mail-message alert-info">
            <div>
              <Link to={`/admin/users/${encodeURIComponent(userId)}`} className="mail-link" state={listState}>
                {mainAccount?.email || (data ? "Main account unavailable" : "Selected main account")}
              </Link>
              {mainAccount?.readOnlyReason && <p>{mainAccount.readOnlyReason}</p>}
            </div>
            {listState.userListKey && <Link to="/admin/users" className="mail-link" state={listState}>Back to users</Link>}
            <button className="mail-link" type="button" onClick={() => filterAccount("")}>Show all mailboxes</button>
          </div>
        )}
        <p className="inline-help">
          ChemVault Mail controls sending, receiving and sign-in through the Mail role.
          {data?.canEdit === false && " Your access to these records is read only."}
        </p>
        {error || targetMismatch ? <MailLoadError error={error || "Could not confirm the selected main account. Retry or clear filters."} retry={reload} />
          : !data ? <LoadingBlock label="Loading mailboxes…" />
          : accounts.length === 0 ? (
            <EmptyState title={filtered ? "No matching mailboxes" : "No mailboxes assigned"}
              description={filtered ? "Try a different name, address or status." : "Assign a mailbox to an existing main account."}
              action={filtered && !userId && <button type="button" className="secondary-button" onClick={() => filterAccount("")}>Show all mailboxes</button>} />
          ) : (
            <>
              <table className="mail-table" aria-label="Mailboxes by main account" aria-busy={loading}>
                <thead>
                  <tr>
                    <th scope="col">Main account</th>
                    <th scope="col">Mailbox</th>
                    <th scope="col">Mail role</th>
                    <th scope="col">Status</th>
                    <th scope="col">Quota</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.map((account) => (
                    <tr key={account.id}>
                      <td data-label="Main account">
                        <Link to={`/admin/users/${encodeURIComponent(account.userId)}`} state={listState} className="mail-link mail-address">
                          <MailAddress value={account.user?.email || account.userId} />
                        </Link>
                        {account.mailboxCount && account.mailboxCount > 1 ? (
                          <button type="button" className="mail-link mail-related"
                            aria-label={`Show ${account.mailboxCount} mailboxes for ${account.user?.email || account.userId}`}
                            onClick={() => filterAccount(account.userId)}>{account.mailboxCount} mailboxes</button>
                        ) : account.user?.name && <span>{account.user.name}</span>}
                      </td>
                      <td data-label="Mailbox">
                        <strong className="mail-address"><MailAddress value={account.mailAddress} /></strong>
                        {account.aliasesUnreadable ? <span>Aliases unavailable</span> : account.aliases.length > 0 ? (
                          <details className="mail-related">
                            <summary>{account.aliases.length} {account.aliases.length === 1 ? "alias" : "aliases"}</summary>
                            {account.aliases.map((alias, i) => <span className="mail-address" key={i}><MailAddress value={alias} /></span>)}
                          </details>
                        ) : account.displayName && <span>{account.displayName}</span>}
                      </td>
                      <td data-label="Mail role">{roleLabels[account.mailRole] || "Unknown"}</td>
                      <td data-label="Status"><StatusBadge value={account.mailStatus} /></td>
                      <td data-label="Quota">{account.mailboxQuotaMb.toLocaleString("en-GB")} MB</td>
                      <td className="mail-row-action">
                        {account.readOnlyReason || data.canEdit === false ? (
                          <span>{account.readOnlyReason || "Read only"}</span>
                        ) : (
                          <button type="button" className="secondary-button" onClick={() => { if (!loading) setEditor(account); }}
                            aria-disabled={loading} aria-label={`Edit mailbox ${account.mailAddress}`}>
                            <Edit3 size={14} aria-hidden />Edit
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="mail-pager">
                <p role="status">
                  {loading ? "Refreshing mailboxes…" : total === undefined ? `${accounts.length} mailboxes shown`
                    : `${offset + 1}–${offset + accounts.length} of ${total} ${total === 1 ? "mailbox" : "mailboxes"}`}
                </p>
                {total !== undefined && total > pageSize && (
                  <>
                    <button type="button" className="secondary-button" disabled={loading || !offset}
                      onClick={() => setOffset((n) => n - pageSize)}>Previous</button>
                    <button type="button" className="secondary-button" disabled={loading || offset + accounts.length >= total}
                      onClick={() => setOffset((n) => n + pageSize)}>Next</button>
                  </>
                )}
              </div>
            </>
          )}
      </div>
      {editor && <AdminMailboxEditor account={editor === "new" ? null : editor} fixedOwner={editor === "new" ? mainAccount : undefined}
        onClose={(refresh) => { setEditor(null); if (refresh) reload(); }} />}
    </section>
  );
}
