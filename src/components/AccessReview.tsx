import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { qtmPermission, evaluateAccessPath } from "../../functions/_shared/accessPolicy";
import { getPermissionDisplay } from "../lib/permissionDisplay";
import { apiRequest, ApiClientError } from "../lib/api";
import {
  accessPayload, affectedPages, codexAccessPermission, initialAccess, optionalDependencies, previewAccess,
  describeDecision, resultLabel, serviceName, stageChanges,
  type AccessChange, type AccessEditor, type AccessInput, type AccessSnapshot,
} from "../lib/adminAccess";
import { useUnsavedChanges } from "../lib/useUnsavedChanges";
import { useManagedUser, type ManagedSnapshot } from "./ManagedUser";
import { Modal } from "./Modal";
import { useToast } from "./Toast";
import { ButtonSpinner, SaveBar } from "./UiPrimitives";

export function useAccessEditor(editor: AccessEditor) {
  const { access, base, detail, reload, accept } = useManagedUser();
  const { notify } = useToast();
  const [changes, setChanges] = useState<AccessChange[]>([]);
  const [review, setReview] = useState(false);
  const [latest, setLatest] = useState<ManagedSnapshot | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const lastControl = useRef<HTMLElement | null>(null);
  const restore = useRef(false);
  const preview = useMemo(() => previewAccess(access, changes), [access, changes]);
  const draft = useMemo(() => initialAccess(preview), [preview]);
  const qtm = changes.some(({ key }) => key === qtmPermission);
  const saml = changes.some(({ key }) => key === codexAccessPermission);
  const locked = busy || !access.canManageAccess || Boolean(failure);
  useUnsavedChanges(changes.length > 0, busy);

  useEffect(() => {
    if (!restore.current || busy || review || latest || failure) return;
    restore.current = false;
    const control = lastControl.current;
    const focus = control?.isConnected && !control.matches(":disabled") ? control : search.current;
    focus?.focus({ preventScroll: true });
    focus?.scrollIntoView({ block: "nearest" });
  }, [busy, changes, failure, latest, review]);

  function stage(inputs: AccessInput[]) {
    if (locked || !inputs.length) return;
    const control = document.activeElement;
    if (control instanceof HTMLElement && control.closest(".managed-user")) lastControl.current = control;
    setChanges((current) => {
      const proposed = stageChanges(access, current, inputs);
      const required = new Set(optionalDependencies(access, proposed).map((s) => "service:" + s + ":access"));
      return proposed.filter((item) => !item.dependency || required.has(item.key));
    });
  }

  function reset() {
    if (inFlight.current) return;
    restore.current = true;
    setChanges([]);
    setReview(false);
    if (failure) void refresh(true);
  }

  function adopt(next: ManagedSnapshot, keep: boolean) {
    // Never reapply a suggested cross-service grant to a newer policy.
    const remaining = keep ? stageChanges(next.access, [], changes.filter((change) => !change.dependency)) : [];
    restore.current = true;
    accept(next);
    setLatest(null);
    setChanges(remaining);
    setFailure("");
    setReview(false);
  }

  async function refresh(discard = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const next = await reload();
      if (discard || !changes.length) adopt(next, false);
      else setLatest(next);
    } catch (err) {
      setFailure(err instanceof ApiClientError ? err.message : "Could not verify the latest settings. Check your connection and retry.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function save() {
    if (locked || !review || !changes.length || inFlight.current || detail.user.id !== access.userId) return;
    inFlight.current = true;
    setBusy(true);
    let submitted = false;
    let written = false;
    try {
      const body = accessPayload(access, editor, changes);
      submitted = true;
      const result = await apiRequest<{ userId: string }>("/api" + base + "/" + editor, {
        method: "PATCH", body: JSON.stringify(body),
      });
      written = true;
      if (result?.userId !== access.userId) throw new Error("Unexpected response");
      const next = await reload();
      const saved = initialAccess(next.access);
      if (changes.some((item) => saved[item.domain][item.key] !== item.value)) {
        setFailure("The saved values differ from your draft. Review the current settings before trying again.");
        setLatest(next);
      } else {
        adopt(next, false);
        notify({ title: "Access saved and verified", description: detail.user.name, tone: "success" });
      }
    } catch (err) {
      const message = !written && (err instanceof ApiClientError || (!submitted && err instanceof Error)) ? err.message :
        "The save could not be verified. Check the current settings before retrying.";
      setFailure(message);
    } finally {
      setReview(false);
      setBusy(false);
      inFlight.current = false;
    }
  }

  return {
    editor, access, preview, draft, search, changes, stage, locked, qtm, saml, busy, failure, refresh, latest, adopt,
    review, setReview, reset, save, closeLatest: () => setLatest(null),
  };
}

type Editor = ReturnType<typeof useAccessEditor>;

function permissionLabel(data: AccessSnapshot, key: string) {
  const definition = data.definitions.find((item) => item.key === key);
  return definition ? getPermissionDisplay(definition).title : key;
}

function fieldName(data: AccessSnapshot, change: AccessChange) {
  if (change.domain === "permissions") return permissionLabel(data, change.key);
  return change.domain === "services" ? "Service · " + serviceName(data, change.key)
    : "Page · " + (data.pageGroups.find((g) => g.key === change.key)?.name ?? change.key);
}

export function AccessWarning({ model }: { model: Editor }) {
  const warning = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (model.failure && !model.latest && !model.busy) {
      warning.current?.focus({ preventScroll: true });
      warning.current?.scrollIntoView({ block: "center" });
    }
  }, [model.failure, model.latest, model.busy]);
  if (model.failure) return (
    <div role="alert" className="admin-notice danger" tabIndex={-1} ref={warning}>
      <div><strong>{model.failure}</strong>{model.changes.length > 0 && <p>Your draft is still here. Review the server values before saving again.</p>}</div>
      <button className="secondary-button" type="button" disabled={model.busy} onClick={() => void model.refresh()}>Review latest settings</button>
    </div>
  );
  if (!model.access.canManageAccess) return <p className="admin-notice">{model.access.accessRestriction || "This account is read only."}</p>;
  return null;
}

export function AccessReview({ model }: { model: Editor }) {
  const { access, preview, changes, busy, latest, qtm, saml, review, setReview } = model;
  const { detail: { user } } = useManagedUser();
  const dependencies = model.editor === "permissions" ? optionalDependencies(access, changes) : [];
  const blockedServices = new Set(changes.filter((change) => change.domain === "pages" && change.value === "active")
    .map(({ key }) => evaluateAccessPath(preview, { page: key }))
    .filter((decision) => decision.serviceKey && decision.blockedBy === "service")
    .map((decision) => serviceName(access, decision.serviceKey!)));
  const affected = review ? affectedPages(access, preview) : [];
  const current = latest ? initialAccess(latest.access) : null;
  const mailboxChanged = saml && latest && latest.access.samlMailbox !== access.samlMailbox;
  const identityChanged = latest && (latest.detail.user.email !== user.email || latest.detail.user.name !== user.name ||
    latest.detail.user.role !== user.role || latest.detail.user.systemRole !== user.systemRole);
  const canKeep = latest?.access.canManageAccess && !identityChanged && !mailboxChanged && (!qtm || latest.access.canManageQtm) && (!saml || latest.access.canManageSaml) &&
    changes.every(({ domain, key }) => current && Object.prototype.hasOwnProperty.call(current[domain], key));
  const target = user.name + " · " + user.email;
  const enablesUserApi = changes.some(({ key, value }) => key === "admin:users:view" && value === "allow");
  const revoking = changes.some(({ key, before, value, domain }) =>
    (before === "allow" || before === "active") && (value !== before) &&
    (domain === "services" || key.startsWith("service:") || key.includes("admin")));
  const elevated = changes.some(({ key, value }) =>
    (value === "allow" || value === "active") && (key.includes("admin") || key === codexAccessPermission));
  return (
    <>
      <SaveBar dirtyCount={changes.length} onReset={model.reset} onSave={() => setReview(true)} saving={busy}
        disabled={model.locked} saveLabel="Review changes" />
      <Modal open={review} size="md" title={qtm ? "Review QTM Workspace access" : saml ? "Review OpenAI Codex SSO" : "Review access changes"} description={target}
        onClose={() => { if (!busy) setReview(false); }}
        footer={<>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => setReview(false)}>Cancel</button>
          <button type="button" className="primary-button" disabled={model.locked || !changes.length} onClick={() => void model.save()}>
            {busy ? <ButtonSpinner label="Verifying…" /> : "Save " + changes.length + (changes.length === 1 ? " change" : " changes")}
          </button>
        </>}>
        <div className="access-review admin-ui">
          {qtm && <p className="admin-notice">
            {evaluateAccessPath(preview, { permission: qtmPermission }).allowed
              ? "Allow this account to use its own QTM workspace? Work files expire after five days."
              : "Revoke this account’s QTM access? Existing sessions will lose access at the next check."}
            {" "}No other account or role will change.
          </p>}
          {saml && <p className="admin-notice">Verified mailbox · {access.samlMailbox || "Unavailable"}. This only changes the individual sign-in grant. OpenAI decides workspace membership.</p>}
          {elevated && !saml && <p className="admin-notice"><AlertTriangle size={17} /> Administrative rules are changing. Console entry still requires an admin role.</p>}
          {enablesUserApi && <p className="admin-notice">View Users can give access to administrative user data through the API, even without console entry.</p>}
          {revoking && !qtm && <p className="admin-notice">Removing a service or administrative grant may interrupt existing access. Check the affected pages below.</p>}
          {dependencies.map((service) => {
            const key = "service:" + service + ":access";
            return <label className="optional-dependency" key={key}>
              <input type="checkbox" disabled={busy} checked={changes.some((change) => change.dependency && change.key === key)}
                onChange={(event) => model.stage([{ domain: "permissions", key, value: event.target.checked ? "allow" : "inherit", dependency: true }])} />
              <span>Also allow entry to {serviceName(access, service)}<small>Optional service dependency. Other pages using this service may become available.</small></span>
            </label>;
          })}
          {blockedServices.size > 0 && <p className="admin-notice">Page access will remain blocked. Review the required service separately in Services · {[...blockedServices].join(", ")}</p>}
          <h3>Direct changes ({changes.length})</h3>
          <ul className="change-list">{changes.map((change) =>
            <li key={change.domain + change.key}>
              <span>{fieldName(access, change)}
                {change.domain === "permissions" && <small><code>{change.key}</code></small>}
                {change.dependency && <small>Added dependency</small>}
              </span>
              <span className="value-diff">{change.before} <ArrowRight size={14} aria-label="to" /> <strong>{change.value}</strong></span>
            </li>)}</ul>
          {affected.length > 0 ? <>
            <h3>Affected pages ({affected.length})</h3>
            <ul className="change-list">{affected.map((page) =>
              <li key={page.key}>
                <span>{page.name}</span>
                <span>{resultLabel(page.current)} → {resultLabel(page.next)}</span>
                {page.current.reason !== page.next.reason && <small className="review-detail">
                  {describeDecision(access, page.current)} → {describeDecision(preview, page.next)}
                </small>}
                {page.actions.length > 0 && <details className="review-detail">
                  <summary>{page.actions.length} {page.actions.length === 1 ? "action result changed" : "action results changed"}</summary>
                  {page.actions.map(({ key, before, after }) => <p key={key}>
                    <strong>{permissionLabel(access, key)}</strong> · {resultLabel(before)} → {resultLabel(after)}
                  </p>)}
                </details>}
              </li>)}</ul>
          </> : !qtm && !saml && <p>No change to effective page access. Check service or account restrictions if access is still blocked.</p>}
          <p className="admin-muted">Only these direct changes will be saved. Inherit removes an override and applies the current access rules.</p>
        </div>
      </Modal>
      <Modal open={Boolean(latest)} title="Check the latest settings" description={target}
        onClose={model.closeLatest}
        footer={latest && <>
          <button type="button" className="secondary-button" onClick={() => model.adopt(latest, false)}>Discard my draft</button>
          <button type="button" className="primary-button" disabled={!canKeep} onClick={() => model.adopt(latest, true)}>Keep edits for review</button>
        </>}>
        {latest && current && <div className="access-review admin-ui">
          {identityChanged && <p className="admin-notice">Account details changed. The current account is {latest.detail.user.name} · {latest.detail.user.email} · {latest.detail.user.role} · {latest.detail.user.systemRole}. Discard the draft and check the target again.</p>}
          {changes.some((change) => change.dependency) && <p>Optional service grants will be removed. Review dependencies again after loading the latest settings.</p>}
          <p>{identityChanged ? "Your previous changes have not been reapplied." : mailboxChanged ? "The verified mailbox changed. Discard this draft and check the new mailbox before granting sign-in."
            : !canKeep ? "Your editing access or the catalog changed. Discard this draft to reload."
            : "Compare the current settings with your draft. Keeping edits does not save anything."}</p>
          <ul className="change-list">{changes.map((change) =>
            <li key={change.domain + change.key}>
              <span>{fieldName(access, change)}<small>{change.key} · Previously {change.before}</small></span>
              <span>Server · {current[change.domain][change.key] ?? "Unavailable"}<small>Draft · {change.value}</small></span>
            </li>)}</ul>
        </div>}
      </Modal>
    </>
  );
}
