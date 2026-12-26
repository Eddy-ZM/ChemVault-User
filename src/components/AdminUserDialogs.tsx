import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ApiClientError, apiRequest } from "../lib/api";
import { useUnsavedChanges } from "../lib/useUnsavedChanges";
import {
  accountRestrictions, accountRoles, accountState, canGrantRole, changeNewIdentity, createAccountPayload,
  editableStatuses, editFields, mailboxPayload, newAccount, reviewAccount, reviewedUser, roleLabel,
  suggestedMailbox, systemRoles, type AccessFields, type MailDraft,
} from "../lib/adminUserList";
import type { MailAccount, SystemRole, User, UserRole, UserStatus } from "../lib/types";
import { ConfirmDialog, Modal } from "./Modal";
import { useToast } from "./Toast";
import { ButtonSpinner, SaveBar } from "./UiPrimitives";

interface DialogProps {
  actor: User;
  onClose: () => void;
  onSaved: () => void;
}

interface TargetProps extends DialogProps { target: User }

function useSubmission(dirty: boolean) {
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  useUnsavedChanges(dirty, saving);
  async function run(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof TypeError ? new Error("Connection interrupted. Check the account before retrying.")
        : err instanceof Error ? err : new Error("The request failed. Check the account before retrying."));
    } finally {
      setSaving(false);
      pending.current = false;
    }
  }
  return { saving, error, setError, run };
}

function DialogError({ error }: { error: Error | null }) {
  const message = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (error) message.current?.focus(); }, [error]);
  if (!error) return null;
  return <div ref={message} role="alert" tabIndex={-1} className="alert-error">{error.message}</div>;
}

function AccountFields({ actor, draft, owner, creating, update }: {
  actor: User;
  draft: AccessFields;
  owner?: boolean;
  creating?: boolean;
  update: (changes: Partial<AccessFields>) => void;
}) {
  const statuses: UserStatus[] = creating ? ["active", "disabled"] : editableStatuses;
  return <>
    <div className="user-access-fields">
      <label>Account role
        <select value={draft.role} onChange={(e) => update({ role: e.target.value as UserRole })}>
          {accountRoles.map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}
        </select>
      </label>
      <label>System role
        <select value={draft.systemRole} disabled={owner} onChange={(e) => update({ systemRole: e.target.value as SystemRole })}>
          {systemRoles.map((role) => <option key={role} value={role} disabled={!canGrantRole(actor, role)}>{roleLabel(role)}</option>)}
        </select>
      </label>
      <label>Status
        <select value={draft.status} disabled={owner} onChange={(e) => update({ status: e.target.value as UserStatus })}>
          {statuses.map((status) => <option key={status} value={status}>{roleLabel(status)}</option>)}
        </select>
      </label>
    </div>
    <p className="inline-help">Account role sets usage limits. Choosing Admin also opens the admin area.
      System role sets inherited permissions. ChemVault Mail controls the Mail role.</p>
    {actor.systemRole !== "owner" && <p className="inline-help">
      Only owners can grant Owner. A super admin or owner can grant Super admin.
    </p>}
  </>;
}

function MailFields({ value, update }: { value: MailDraft; update: (changes: Partial<MailDraft>) => void }) {
  return <>
    <div className="form-grid">
      <label>Mail address *
        <input required type="email" value={value.mailAddress} onChange={(e) => update({ mailAddress: e.target.value })} />
      </label>
      <label>Mail display name
        <input maxLength={160} value={value.displayName} onChange={(e) => update({ displayName: e.target.value })} />
      </label>
      <label>Mailbox quota (MB) *
        <input required type="number" min="0" step="1" value={value.mailboxQuotaMb} onChange={(e) => update({ mailboxQuotaMb: e.target.value })} />
      </label>
      <label>Aliases
        <input value={value.aliases} onChange={(e) => update({ aliases: e.target.value })} />
        <span className="inline-help">Up to 20 full email addresses separated by commas.</span>
      </label>
    </div>
    <p className="inline-help">Sending, receiving and mail sign-in depend on the Mail role in ChemVault Mail.</p>
  </>;
}

function useAccountReview<T extends HTMLElement>(saving: boolean, onClose: () => void) {
  const content = useRef<T>(null);
  const [confirm, setConfirm] = useState(false);
  function backOrClose() {
    if (saving) return;
    if (!confirm) return onClose();
    setConfirm(false);
    window.requestAnimationFrame(() => {
      content.current?.querySelector<HTMLElement>("input:enabled, select:enabled")?.focus();
    });
  }
  return { content, confirm, setConfirm, backOrClose };
}

function ConfirmFooter({ saving, label, onBack, onConfirm }: {
  saving: boolean; label: string; onBack: () => void; onConfirm: () => void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { back.current?.focus({ preventScroll: true }); }, []);
  return <>
    <button ref={back} className="secondary-button" type="button" onClick={onBack} disabled={saving}>Back to edit</button>
    <button className="primary-button" type="button" onClick={onConfirm} disabled={saving}>
      {saving ? <ButtonSpinner label="Saving…" /> : label}
    </button>
  </>;
}

export function EditUserDialog({ actor, target, onClose, onSaved }: TargetProps) {
  const { notify } = useToast();
  const [user, setUser] = useState(target);
  const [draft, setDraft] = useState(() => editFields(target));
  const [conflict, setConflict] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const rules = accountRestrictions(actor, user);
  const { changes, patch, needsConfirmation } = reviewAccount(user, draft);
  const protectedChange = rules.owner && Boolean(patch.systemRole || patch.status);
  const { saving, error, setError, run } = useSubmission(changes.length > 0);
  const { content, confirm, setConfirm, backOrClose } = useAccountReview<HTMLDivElement>(saving, onClose);
  const path = "/api/admin/users/" + encodeURIComponent(user.id);

  function save() {
    if (saving || conflict || !changes.length || !rules.canEdit || protectedChange) return;
    if (needsConfirmation && !confirm) {
      setConfirm(true);
      return;
    }
    void run(async () => {
      try {
        const result = await apiRequest<{ user: User }>(path, {
          method: "PATCH", body: JSON.stringify({ ...patch, ...reviewedUser(user) }),
        });
        if (result?.user?.id !== user.id || changes.some(({ field }) => result.user[field] !== draft[field])
            || (patch.status && result.user.globalStatus !== patch.status)) {
          setConflict(true);
          throw new Error("The updated account could not be verified. Review it before retrying.");
        }
        notify({ title: "Account updated", description: result.user.email, tone: "success" });
        onSaved();
      } catch (err) {
        setConfirm(false);
        if (err instanceof ApiClientError && [403, 404, 409].includes(err.status)) setConflict(true);
        throw err;
      }
    });
  }

  function reviewLatest() {
    void run(async () => {
      const result = await apiRequest<{ user: User }>(path);
      if (result?.user?.id !== user.id) throw new Error("The requested user could not be verified.");
      setUser(result.user);
      // Keep only intentional edits. The next review shows the latest saved values.
      setDraft({ ...editFields(result.user), ...patch });
      setConflict(false);
      setReviewed(true);
    });
  }

  return <Modal open title={confirm ? "Confirm account changes" : "Edit account"}
    description={user.name + " · " + user.email} onClose={backOrClose}
    footer={confirm
      ? <ConfirmFooter saving={saving} label="Confirm changes" onBack={backOrClose} onConfirm={save} />
      : <div className="user-edit-footer">
          <button className="secondary-button" type="button" onClick={onClose} disabled={saving}>Cancel</button>
          {conflict ? <button type="button" className="primary-button" onClick={reviewLatest} disabled={saving}>Review latest</button>
            : rules.canEdit && <SaveBar dirtyCount={changes.length} saving={saving} onSave={save}
                saveLabel={needsConfirmation ? "Review changes" : "Save changes"} disabled={protectedChange}
                onReset={() => { setError(null); setDraft(editFields(user)); }} />}
        </div>}>
    <div className="admin-user-form" ref={content}>
      <DialogError error={error} />
      {reviewed && <p className="alert-info" role="status">Latest account loaded. Review your remaining changes before saving.</p>}
      {rules.reason && <p className="alert-info">{rules.reason}</p>}
      {!confirm && rules.canEdit && <fieldset disabled={saving}>
        <AccountFields actor={actor} draft={draft} owner={rules.owner}
          update={(change) => setDraft({ ...draft, ...change })} />
        {user.status !== user.globalStatus && <p className="inline-help">
          Account status is {roleLabel(user.status)}. Global status is {roleLabel(user.globalStatus)}. Changing status sets both.
        </p>}
      </fieldset>}
      {changes.length > 0 && <div className="user-review">
        <h3>Proposed changes</h3>
        {changes.map((change) => <p key={change.field}>
          {change.label} <span>{change.before} → <strong>{change.after}</strong></span>
        </p>)}
        {patch.status && patch.status !== "active" && <p>All sessions will end and sign-in will be blocked.</p>}
        {(patch.role || patch.systemRole) && draft.role === "admin" &&
          <p>The Admin account role grants administration access regardless of System role.</p>}
        {(patch.role || patch.systemRole) && <p>OpenAI Codex SSO and the Mail role will remain unchanged.</p>}
      </div>}
    </div>
  </Modal>;
}

export function AddUserDialog({ actor, onClose, onSaved }: DialogProps) {
  const { notify } = useToast();
  const [form, setForm] = useState(newAccount);
  const { saving, error, run } = useSubmission(form !== newAccount);
  const { content, confirm, setConfirm, backOrClose } = useAccountReview<HTMLFormElement>(saving, onClose);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    void run(async () => {
      const payload = createAccountPayload(form);
      if (!confirm && (payload.role === "admin" || payload.systemRole !== "user")) {
        setConfirm(true);
        return;
      }
      const result = await apiRequest<{ user: User; mailAccount: MailAccount | null }>("/api/admin/users", {
        method: "POST", body: JSON.stringify(payload),
      });
      if (!result?.user?.id || result.user.email !== payload.email) throw new Error("Account creation could not be verified. Check the list before retrying.");
      notify({ title: "Account created", description: result.user.email, tone: "success" });
      onSaved();
    });
  }

  return <Modal open title={confirm ? "Confirm account access" : "Add ChemVault account"}
    description={confirm ? "Review the new account and its access before creating it." : "Fields marked * are required."}
    onClose={backOrClose}
    footer={confirm ? <ConfirmFooter saving={saving} label="Create account" onBack={backOrClose} onConfirm={submit} />
      : <>
        <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
        <button className="primary-button" type="submit" form="create-user-form" disabled={saving}>
          {saving ? <ButtonSpinner label="Creating…" /> : form.role === "admin" || form.systemRole !== "user" ? "Review access" : "Create account"}
        </button>
      </>}>
    <form id="create-user-form" className="admin-user-form" ref={content} onSubmit={submit}>
      <DialogError error={error} />
      {confirm ? <div className="user-review">
        <h3>{form.name} · {form.email}</h3>
        <p>Account role <strong>{roleLabel(form.role)}</strong></p>
        <p>System role <strong>{roleLabel(form.systemRole)}</strong></p>
        <p>Status <strong>{roleLabel(form.status)}</strong></p>
        {form.assignMailbox && <p>Mailbox <strong>{form.mailbox.mailAddress} · {form.mailbox.mailboxQuotaMb} MB</strong></p>}
        {form.role === "admin" && <p>The Admin account role grants administration access regardless of System role.</p>}
        <p>OpenAI Codex SSO requires a separate explicit grant.</p>
      </div> : <>
        <fieldset disabled={saving}>
          <legend>Identity</legend>
          <div className="form-grid">
            <label>Display name *
              <input required maxLength={160} value={form.name}
                onChange={(e) => setForm(changeNewIdentity(form, "name", e.target.value))} />
            </label>
            <label>Primary email *
              <input required type="email" value={form.email}
                onChange={(e) => setForm(changeNewIdentity(form, "email", e.target.value))} />
            </label>
            <label>Institution
              <input maxLength={180} value={form.institution} onChange={(e) => setForm({ ...form, institution: e.target.value })} />
            </label>
            <label>Field of interest
              <input maxLength={120} value={form.fieldOfInterest} onChange={(e) => setForm({ ...form, fieldOfInterest: e.target.value })} />
            </label>
          </div>
          <label>Temporary password
            <input type="password" minLength={8} placeholder="Optional · 8 characters minimum" autoComplete="new-password"
              value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <span className="inline-help">Leave blank to issue no usable local password. An active user must sign in with a supported
              provider matching their account or valid linked Mail credentials until a password is set.</span>
          </label>
        </fieldset>
        <fieldset disabled={saving}>
          <legend>Access</legend>
          <AccountFields actor={actor} draft={form} creating update={(change) => setForm({ ...form, ...change })} />
        </fieldset>
        <fieldset disabled={saving}>
          <legend>Optional mailbox</legend>
          <label className="checkbox-row">
            <input type="checkbox" checked={form.assignMailbox} onChange={(e) => setForm({ ...form, assignMailbox: e.target.checked })} />
            Assign a ChemVault mailbox now
          </label>
          {form.assignMailbox && <MailFields value={form.mailbox} update={(changes) => setForm({
            ...form, mailbox: { ...form.mailbox, ...changes },
            editedAddress: form.editedAddress || "mailAddress" in changes,
            editedDisplayName: form.editedDisplayName || "displayName" in changes,
          })} />}
        </fieldset>
      </>}
    </form>
  </Modal>;
}

export function AssignUserMailbox({ actor, target, onClose, onSaved }: TargetProps) {
  const { notify } = useToast();
  const [user, setUser] = useState(target);
  const [conflict, setConflict] = useState(false);
  const [initial] = useState(() => suggestedMailbox(target.email, target.name));
  const [draft, setDraft] = useState(initial);
  const { saving, error, run } = useSubmission(initial !== draft);
  const rules = accountRestrictions(actor, user);
  function reviewLatest() {
    void run(async () => {
      const result = await apiRequest<{ user: User }>("/api/admin/users/" + encodeURIComponent(target.id));
      if (result?.user?.id !== target.id) throw new Error("The requested user could not be verified.");
      setUser(result.user);
      setConflict(false);
    });
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (conflict || !rules.canAssign) return;
    void run(async () => {
      const payload = mailboxPayload(draft, user.name);
      const body = await apiRequest<{ account: MailAccount }>("/api/admin/mail/accounts", {
        method: "POST", body: JSON.stringify({
          userId: user.id, expectedUserUpdatedAt: user.updatedAt, expectedMailboxCount: user.mailCount ?? 0, ...payload,
        }),
      }).catch((err) => {
        if (err instanceof ApiClientError && err.status === 409) setConflict(true);
        throw err;
      });
      if (body?.account?.userId !== target.id || body.account.mailAddress !== payload.mailAddress) {
        throw new Error("Mailbox assignment could not be verified. Check Mail before retrying.");
      }
      notify({ title: "Mailbox assigned", description: body.account.mailAddress, tone: "success" });
      onSaved();
    });
  }
  return <Modal open title="Assign ChemVault mailbox" description={user.name + " · " + user.email}
    onClose={() => { if (!saving) onClose(); }}
    footer={<>
      <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button>
      {conflict ? <button type="button" className="primary-button" onClick={reviewLatest} disabled={saving}>Review latest</button>
        : <button type="submit" form="quick-mailbox-form" className="primary-button" disabled={saving || !rules.canAssign}>
            {saving ? <ButtonSpinner label="Assigning…" /> : "Assign mailbox"}
          </button>}
    </>}>
    <form id="quick-mailbox-form" className="admin-user-form" onSubmit={submit}>
      <DialogError error={error} />
      {!rules.canAssign ? <p className="alert-info">{rules.reason || "A mailbox is already assigned. Manage additional addresses in Mail."}</p>
        : user !== target && <p className="alert-info">Latest account loaded. Check the main account and mailbox details before assigning.</p>}
      <fieldset disabled={saving}>
        <MailFields value={draft} update={(change) => setDraft({ ...draft, ...change })} />
      </fieldset>
    </form>
  </Modal>;
}

export function DeleteUserDialog({ target, onClose, onSaved }: TargetProps) {
  const { notify } = useToast();
  const { saving, error, run } = useSubmission(false);
  const pending = accountState(target) === "deletion_pending";
  const checkFirst = Boolean(error);
  const consequence = pending
    ? "This account is already blocked. Cleanup will run again. Local data will be permanently removed even if another service still fails. Remote data may remain."
    : "Sessions will end and access will be blocked. Failed cleanup leaves the account pending. Successful cleanup permanently removes the account, mailboxes, linked identities and prior audit history. A deletion record remains.";
  function remove() {
    if (checkFirst) return onSaved();
    void run(async () => {
      const response = await apiRequest<{ pending: boolean; ok: boolean; forcedLocalDeletion?: boolean; deletedUser: { id: string } }>(
        "/api/admin/users/" + encodeURIComponent(target.id),
        { method: "DELETE", body: JSON.stringify(reviewedUser(target)) },
      );
      if (response?.deletedUser?.id !== target.id || (!response.ok && !response.pending)) {
        throw new Error("Removal could not be verified. Check the account before retrying.");
      }
      notify({
        title: response.pending ? "Deletion pending" : response.forcedLocalDeletion ? "Local account removed" : "User deleted",
        description: response.pending ? "Sign-in is blocked. Review service cleanup in the user overview." : target.email,
        tone: "warning",
      });
      onSaved();
    });
  }
  return <ConfirmDialog open busy={saving} tone={checkFirst ? "default" : "danger"}
    title={checkFirst ? "Review the account" : pending ? "Force local removal?" : "Delete user?"}
    description={`${target.name} · ${target.email}. ${error ? error.message : consequence}`}
    confirmLabel={checkFirst ? "Refresh users" : pending ? "Force local removal" : "Delete user"}
    onCancel={onClose} onConfirm={remove} />;
}
