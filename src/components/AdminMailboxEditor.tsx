import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import {
  editableMailStatuses,
  mailboxChanges,
  parseMailboxFields,
  type MailboxFields,
} from "../../functions/_shared/adminMailValidation";
import { ApiClientError, apiRequest } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { MailAccount, User } from "../lib/types";
import { mailRequestError, useAdminMailQuery } from "../lib/useAdminMailQuery";
import { useUnsavedChanges } from "../lib/useUnsavedChanges";
import { MailLoadError } from "./AdminMailHeader";
import { ConfirmDialog, Modal } from "./Modal";
import { useToast } from "./Toast";
import { LoadingBlock, SaveBar } from "./UiPrimitives";

export type DirectoryMailbox = MailAccount & MailboxFields & {
  userUpdatedAt?: string;
  aliasesUnreadable?: boolean;
  mailboxCount?: number;
  readOnlyReason?: string | null;
};
export type MailboxOwner = Pick<User, "id" | "email" | "updatedAt" | "mailCount" | "mailAddress"> & {
  readOnlyReason?: string | null;
};

function MainAccountPicker({ select }: { select: (user: User) => void }) {
  const { user: actor } = useAuth();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ excludeDeleted: "1", page: String(page), pageSize: "20", q: query.trim() });
  const { data, loading, error, reload } = useAdminMailQuery<{ users: User[]; total?: number }>(
    `/api/admin/users?${params}`, "users", query ? 200 : 0,
  );

  function restriction(user: User) {
    if ([user.status, user.globalStatus].includes("deletion_pending")) return "Pending deletion";
    if (user.systemRole === "owner" && actor?.systemRole !== "owner") return "Owner access required";
    if (user.systemRole === "super_admin" && !["owner", "super_admin"].includes(actor?.systemRole || "")) {
      return "Super admin access required";
    }
    return "";
  }

  return (
    <div className="mail-account-picker">
      <label>Search main accounts
        <input type="search" value={query} placeholder="Name or email"
          onChange={(e) => { setQuery(e.target.value); setPage(1); }} />
      </label>
      {error ? <MailLoadError error={error} retry={reload} />
        : loading || !data ? <LoadingBlock label="Loading main accounts…" />
        : data.users.length === 0 ? <p role="status">No matching accounts. Try another search.</p>
        : (
          <>
            <label>Main account
              <select value="" required onChange={(e) => {
                const user = data.users.find(({ id }) => id === e.target.value);
                if (user && !restriction(user)) select(user);
              }}>
                <option value="">Select an account</option>
                {data.users.map((user) => {
                  const reason = restriction(user);
                  return (
                    <option key={user.id} value={user.id} disabled={!!reason}>
                      {user.name} · {user.email}{reason && " · " + reason}
                    </option>
                  );
                })}
              </select>
            </label>
            {data.total !== undefined && data.total > 20 && (
              <div className="mail-pager">
                <p>Page {page} of {Math.ceil(data.total / 20)}</p>
                <button className="secondary-button" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <button className="secondary-button" type="button" disabled={page * 20 >= data.total} onClick={() => setPage(page + 1)}>Next</button>
              </div>
            )}
          </>
        )}
    </div>
  );
}

function draftFrom(account: DirectoryMailbox | null) {
  return {
    mailAddress: account?.mailAddress ?? "",
    displayName: account?.displayName ?? "",
    mailStatus: account?.mailStatus ?? "active",
    mailboxQuotaMb: String(account?.mailboxQuotaMb ?? 1024),
    aliases: account?.aliases.join(", ") ?? "",
  };
}

const labels = {
  mailAddress: "Address", displayName: "Display name", mailStatus: "Status", mailboxQuotaMb: "Quota", aliases: "Aliases",
};

function display(value: MailboxFields[keyof MailboxFields]) {
  if (Array.isArray(value)) return value.join(", ") || "None";
  if (typeof value === "number") return `${value} MB`;
  return value || "None";
}

function getPreview(draft: ReturnType<typeof draftFrom>, account: DirectoryMailbox | null) {
  const original = draftFrom(account);
  const changed = Object.entries(draft).filter(([key, value]) => original[key as keyof typeof draft] !== value);
  const delta = Object.fromEntries(changed);
  const input: Record<string, unknown> = account ? { ...delta } : { ...draft };
  if (typeof input.aliases === "string") input.aliases = input.aliases.trim() ? input.aliases.split(",") : [];
  try {
    const fields = parseMailboxFields(input, account ?? undefined);
    const changes = account ? mailboxChanges(account, fields) : [];
    return { fields, changes, delta, count: account ? changes.length : changed.length, invalid: "" };
  } catch (error) {
    return { fields: null, changes: [], delta, count: changed.length, invalid: (error as Error).message };
  }
}

export function AdminMailboxEditor({ account, fixedOwner, onClose }: {
  account: DirectoryMailbox | null;
  fixedOwner?: MailboxOwner;
  onClose: (refresh: boolean) => void;
}) {
  const { notify } = useToast();
  const [current, setCurrent] = useState(account);
  const [draft, setDraft] = useState(() => draftFrom(account));
  const [selected, setSelected] = useState<MailboxOwner | null>(fixedOwner ?? null);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inFlight = useRef(false);
  const addressInput = useRef<HTMLInputElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const restoreDeleteFocus = useRef(false);
  const { fields, changes, delta, count, invalid } = getPreview(draft, current);
  const dirtyCount = count + Number(!!selected && !fixedOwner);
  const owner = current?.user || selected;
  const userId = current?.userId ?? selected?.id;
  const canSave = !!(userId && fields && dirtyCount && !conflict && !current?.readOnlyReason && !selected?.readOnlyReason);
  useUnsavedChanges(!!dirtyCount, busy);

  useEffect(() => {
    if (confirmDelete || !restoreDeleteFocus.current) return;
    restoreDeleteFocus.current = false;
    const frame = requestAnimationFrame(() => deleteButton.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [confirmDelete]);

  function cancel() {
    if (!inFlight.current) onClose(conflict || reviewed);
  }

  function reset() {
    setDraft(draftFrom(current));
    if (!fixedOwner) setSelected(null);
    setReviewed(false);
    if (!conflict) setError("");
    addressInput.current?.focus();
  }

  async function reviewLatest() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      if (!current) {
        if (!selected) return;
        const params = new URLSearchParams({ userId: selected.id, limit: "1" });
        const { mainAccount, canEdit } = await apiRequest<{ mainAccount: MailboxOwner | null; canEdit: boolean }>(
          `/api/admin/mail/accounts?${params}`, { cache: "no-store" },
        );
        if (!mainAccount || mainAccount.id !== selected.id || !canEdit || mainAccount.readOnlyReason) {
          setError(mainAccount?.readOnlyReason || "This main account is unavailable. Close the editor and reload.");
          return;
        }
        setSelected(mainAccount);
        setConflict(false);
        setReviewed(true);
        setError("");
        return;
      }
      const { account: latest, canEdit } = await apiRequest<{ account: DirectoryMailbox; canEdit?: boolean }>(
        `/api/admin/mail/accounts/${encodeURIComponent(current.id)}`, { cache: "no-store" },
      );
      if (latest.id !== current.id || latest.userId !== current.userId || canEdit === false || latest.readOnlyReason) {
        setError(latest.readOnlyReason || "The assignment or your access changed. Close this editor and refresh the list.");
        return;
      }
      setCurrent(latest);
      setDraft({ ...draftFrom(latest), ...delta });
      setConflict(false);
      setReviewed(true);
      setError("");
    } catch (err) {
      setError(mailRequestError(err, "Could not refresh this mailbox. Check the connection and retry."));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function save(remove = false) {
    if (inFlight.current || !userId || (remove ? !current || dirtyCount || conflict : !canSave)) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const path = "/api/admin/mail/accounts" + (current ? "/" + encodeURIComponent(current.id) : "");
      const body = current ? {
        userId, expectedUpdatedAt: current.updatedAt, expectedUserUpdatedAt: current.userUpdatedAt,
        ...(!remove && Object.fromEntries(changes.map(({ field, after }) => [field, after]))),
      } : { userId, expectedUserUpdatedAt: selected?.updatedAt, expectedMailboxCount: selected?.mailCount, ...fields };
      const response = await apiRequest<{ ok?: boolean; account?: MailAccount }>(path, {
        method: remove ? "DELETE" : current ? "PATCH" : "POST", body: JSON.stringify(body),
      });
      const saved = response.account;
      if (remove ? !response.ok : !saved || saved.userId !== userId || (current && saved.id !== current.id)) {
        throw new Error("Unverified mailbox save");
      }
      notify({ tone: "success", title: remove ? "Mailbox deleted" : current ? "Mailbox updated" : "Mailbox assigned",
        description: saved?.mailAddress || current?.mailAddress });
      onClose(true);
    } catch (err) {
      setConfirmDelete(false);
      setError(mailRequestError(err, "Could not confirm this change. Check the latest record before retrying."));
      if (err instanceof ApiClientError && [403, 404, 409].includes(err.status) && err.code !== "EMAIL_ALREADY_EXISTS") {
        if (current || fixedOwner) setConflict(true);
        else setSelected(null);
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (current && confirmDelete) return (
    <ConfirmDialog open title="Delete mailbox?" confirmLabel="Delete mailbox" tone="danger" busy={busy}
      description={`Soft delete ${current.mailAddress} from ${owner?.email || current.userId} in User Center. The main account and other mailboxes stay unchanged. This may affect Codex sign-in.`}
      onCancel={() => {
        restoreDeleteFocus.current = true;
        setConfirmDelete(false);
      }} onConfirm={() => void save(true)} />
  );

  return (
    <Modal open title={current ? "Edit mailbox" : "Assign mailbox"} onClose={cancel}
      footer={
        <div className="mail-editor-footer">
          {error ? <div role="alert" className="alert-error mail-message">
            <span>{error}</span>{conflict && <button type="button" className="secondary-button" disabled={busy}
              onClick={() => void reviewLatest()}>Review latest</button>}
          </div> : invalid && (current || draft.mailAddress) ? <p className="alert-error" role="alert">{invalid}</p>
            : !current && (!selected || !draft.mailAddress) ? (
              <p className="inline-help">Choose a main account and enter the mail address to assign.</p>
            ) : null}
          {changes.length > 0 && (
            <dl className="mail-preview" aria-label="Pending mailbox changes">
              {changes.map(({ field, before, after }) => (
                <div key={field}>
                  <dt>{labels[field]}</dt><dd>{display(before)} <span aria-hidden>→</span><span className="sr-only"> to </span> <b>{display(after)}</b></dd>
                </div>
              ))}
            </dl>
          )}
          {selected && fields && (
            <dl className="mail-preview" aria-label="New mailbox assignment">
              <div><dt>Main account</dt><dd>{selected.email}</dd></div>
              <div><dt>Mailbox</dt><dd>{fields.mailAddress} · {fields.mailboxQuotaMb} MB · {fields.mailStatus}</dd></div>
              {fields.aliases.length > 0 && <div><dt>Aliases</dt><dd>{fields.aliases.join(", ")}</dd></div>}
            </dl>
          )}
          <div className="mail-editor-actions">
            <button className="secondary-button" type="button" onClick={cancel} disabled={busy}>Cancel</button>
            {!dirtyCount && !current && <button type="button" className="primary-button" disabled>Assign mailbox</button>}
            <SaveBar dirtyCount={dirtyCount} saving={busy} disabled={!canSave} onReset={reset}
              onSave={() => void save()} saveLabel={current ? "Save changes" : "Assign mailbox"} />
          </div>
        </div>
      }>
      <fieldset className="mail-editor" disabled={busy}>
        {owner || current ? (
          <div className="mail-message">
            <div><p className="label">Main account</p><strong>{owner?.email || current?.userId}</strong></div>
            {!current && !fixedOwner && <button className="mail-link" type="button" onClick={() => setSelected(null)}>Change account</button>}
          </div>
        ) : <MainAccountPicker select={(user) => {
          setSelected(user);
          setError("");
          requestAnimationFrame(() => addressInput.current?.focus());
        }} />}
        {reviewed && <p role="status" className="alert-info">Latest values loaded. Your edited fields are retained. Review the differences before saving.</p>}
        <div className="form-grid">
          <label>Mail address
            <input ref={addressInput} type="email" required disabled={current?.aliasesUnreadable}
              autoComplete="off" placeholder="name@example.org" value={draft.mailAddress}
              onChange={(e) => setDraft({ ...draft, mailAddress: e.target.value })} />
          </label>
          <label>Display name
            <input value={draft.displayName} maxLength={160} autoComplete="off"
              onChange={(e) => setDraft({ ...draft, displayName: e.target.value })} />
          </label>
          <label>Mail status
            <select value={draft.mailStatus} onChange={(e) => setDraft({ ...draft, mailStatus: e.target.value as MailboxFields["mailStatus"] })}>
              {editableMailStatuses.map((status) => <option key={status} value={status}>{status[0].toUpperCase() + status.slice(1)}</option>)}
            </select>
          </label>
          <label>Quota (MB)
            <input inputMode="numeric" required value={draft.mailboxQuotaMb} onChange={(e) => setDraft({ ...draft, mailboxQuotaMb: e.target.value })} />
          </label>
        </div>
        <div>
          <label>Aliases
            <input value={draft.aliases} disabled={current?.aliasesUnreadable} autoComplete="off" aria-describedby="alias-help"
              onChange={(e) => setDraft({ ...draft, aliases: e.target.value })} />
          </label>
          <p id="alias-help" className="inline-help mt-1">{current?.aliasesUnreadable
            ? "Stored aliases could not be read. The address and aliases are locked. Other changes leave them intact."
            : "Use up to 20 distinct email addresses, separated by commas."}</p>
        </div>
        <p className="inline-help">ChemVault Mail sets the Mail role. Codex sign-in requires a separate grant and a single linked mailbox that is active and verified.</p>
        {selected && (selected.mailCount || selected.mailAddress) ? (
          <p className="alert-info">This account already has a mailbox. Adding another blocks Codex sign-in while multiple mailboxes are linked.</p>
        ) : changes.some(({ field }) => field === "mailAddress" || field === "mailStatus") ? (
          <p className="alert-info">Changing the address or status may affect eligibility for Codex sign-in.</p>
        ) : null}
        {current && !dirtyCount && !conflict && (
          <div className="mail-danger">
            <button type="button" ref={deleteButton} onClick={() => setConfirmDelete(true)}>
              <Trash2 size={15} aria-hidden />Delete mailbox
            </button>
          </div>
        )}
      </fieldset>
    </Modal>
  );
}
