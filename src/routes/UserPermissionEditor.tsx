import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { AccessReview, AccessWarning, useAccessEditor } from "../components/AccessReview";
import { EffectiveResult, matchesDecision, ResultBadge, useAccessFilter, type AccessFilter } from "../components/EffectiveAccess";
import { useManagedUser } from "../components/ManagedUser";
import { getPermissionDisplay } from "../lib/permissionDisplay";
import { codexAccessPermission, levelInputs, permissionRows, reasons, resultLabel, serviceName, describeDecision,
  type LocalEffect, type PagePermissionLevel } from "../lib/adminAccess";
import { qtmPermission, evaluateAccessPath } from "../../functions/_shared/accessPolicy";

// Retain the public helpers used by the existing grouped-editor regression suite.
export { buildPageDraft, buildPermissionDraft, buildPermissionPageGroups, getPagePermissionLevel } from "../lib/adminAccess";

const levels = [
  { value: "denied", label: "Denied" },
  { value: "read", label: "Read only" },
  { value: "manage", label: "Manage" },
] as const;
type Row = ReturnType<typeof permissionRows>[number];
type Model = ReturnType<typeof useAccessEditor>;

export function UserPermissionEditor() {
  const model = useAccessEditor("permissions");
  const { access, preview, changes, stage, qtm, saml, locked } = model;
  const [bulk, setBulk] = useState<"denied" | "inherit" | "">("");
  const rows = useMemo(() => permissionRows(access, preview, changes), [access, preview, changes]);
  const { controls, visible, needle, focused, filter } = useAccessFilter(rows, "groups", true, model.search);
  const privileged = ["owner", "super_admin"].includes(access.systemRole);
  const matchedPages = visible.filter((row) => row.path && !operationMatch(row, needle));
  const hasQtm = access.definitions.some(({ key }) => key === qtmPermission);

  const hasSso = access.definitions.some(({ key }) => key === codexAccessPermission);

  return (
    <>
      <div className="admin-section-title">
        <div><h2>Page permissions</h2>
          <p>Choose a page level or expand individual actions. Results check account, service and page rules. Local routes can use separate sign-in or role checks.</p>
        </div>
      </div>
      <AccessWarning model={model} />
      {privileged && <p className="admin-notice">Owner and super admin access overrides ordinary rules. QTM Workspace, OpenAI sign-in and Representative Mail have separate rules.</p>}
      {hasQtm && <WorkspaceGrant model={model} />}
      {hasSso && <SignInGrant model={model} />}
      <div className="admin-panel access-table">
        {controls}
        {visible.length > 0 && <div className="access-batch">
          <h3>Effective access · policy</h3>
          {matchedPages.length > 1 && !privileged && !locked && !qtm && !saml && <div>
            <select aria-label="Bulk page rule" value={bulk} onChange={(event) => setBulk(event.target.value as typeof bulk)}>
              <option value="">Page + actions</option>
              <option value="denied">Deny access</option>
              <option value="inherit">Restore inheritance</option>
            </select>
            <button type="button" className="secondary-button" disabled={!bulk} onClick={() => {
              if (bulk) stage(matchedPages.flatMap(({ group }) => levelInputs(group, bulk)));
              setBulk("");
            }}>Apply to {matchedPages.length} shown pages</button>
          </div>}
        </div>}
        {visible.map((row) => <PermissionRow key={row.key} row={row} model={model} needle={needle} filter={filter} initiallyOpen={row.key === focused}
          readOnly={locked || qtm || saml || (privileged && row.key !== "representative_mail")} />)}
      </div>
      <AccessReview model={model} />
    </>
  );
}

function WorkspaceGrant({ model }: { model: Model }) {
  const { access, preview, draft, locked, changes, qtm, stage } = model;
  const direct = draft.permissions[qtmPermission];
  const occupied = !qtm && changes.length > 0;
  const outcome = evaluateAccessPath(preview, { permission: qtmPermission });
  const owner = access.bootstrapPermissions.includes(qtmPermission);
  const blocked = outcome.blockedBy === "account" || outcome.reason === "service_disabled" ||
    access.rolePermissions.some(({ key, effect }) => key === qtmPermission && effect === "deny");
  const disabled = locked || !access.canManageQtm || occupied;
  const saved = access.permissions.find(({ key }) => key === qtmPermission)?.effect ?? "inherit";
  return (
    <div className="admin-panel workspace-access">
      <ShieldCheck size={20} aria-hidden="true" />
      <div>
        <h3>QTM Workspace {qtm && <span className="preview-label">Preview</span>}</h3>
        <div className="grant-note">{direct === "inherit" ? (owner ? "Owner default · On" : "Default · Off") : direct === "allow" ? "Direct allow" : "Direct deny"}
          {direct !== "inherit" && access.canManageQtm && !qtm && <button className="admin-link remove-rule" type="button"
            disabled={disabled || (blocked && direct === "deny")} onClick={() => stage([{ domain: "permissions", key: qtmPermission, value: "inherit" }])}>
            {owner ? "Restore owner default" : direct === "allow" ? "Remove grant" : "Restore default"}
          </button>}
        </div>
        <p id="qtm-access-policy">{!access.canManageQtm ? "Only the QTM owner can change this account’s access."
          : blocked ? "An account, service or role restriction currently blocks access."
          : occupied ? "Save or reset other changes before editing QTM Workspace."
          : "Only this account can use its workspace. Other members of the same role receive no access. Work files expire after five days."}</p>
      </div>
      <div className="workspace-toggle">
        <ResultBadge decision={outcome} />
        <button type="button" role="switch" aria-label="Allow QTM Workspace" aria-describedby="qtm-access-policy"
          aria-checked={outcome.allowed === true} disabled={disabled || blocked} className="access-switch"
          onClick={() => stage([{ domain: "permissions", key: qtmPermission, value: qtm ? saved : outcome.allowed ? "deny" : "allow" }])}>
          <span />
        </button>
      </div>
      {qtm && <small className="workspace-note">Save or reset this change before editing other permissions.</small>}
    </div>
  );
}

function SignInGrant({ model }: { model: Model }) {
  const { access, preview, draft, locked, changes, saml, stage } = model;
  const direct = draft.permissions[codexAccessPermission];
  const allowed = direct === "allow";
  const occupied = !saml && changes.length > 0;
  const disabled = locked || !access.canManageSaml || occupied || (!allowed && !access.samlMailbox);
  const outcome = evaluateAccessPath(preview, { permission: codexAccessPermission });
  return (
    <div className="admin-panel workspace-access">
      <ShieldCheck size={20} aria-hidden="true" />
      <div>
        <h3>OpenAI Codex SSO {saml && <span className="preview-label">Preview</span>}</h3>
        <div className="grant-note">{direct === "inherit" ? "No individual grant" : allowed ? "Direct allow" : "Direct deny"}
          {direct !== "inherit" && access.canManageSaml && !saml && <button className="admin-link remove-rule" type="button"
            disabled={locked || occupied} onClick={() => stage([{ domain: "permissions", key: codexAccessPermission, value: "inherit" }])}>
            Remove direct rule
          </button>}
        </div>
        <p id="codex-access-policy">{!access.canManageSaml ? "Only an authorized administrator can change this grant."
          : occupied ? "Save or reset other changes to edit sign-in separately."
          : access.samlMailbox ? access.samlMailbox + " · OpenAI controls workspace membership."
          : "Sign-in needs an active account and one verified ChemVault mailbox."}</p>
      </div>
      <div className="workspace-toggle">
        <ResultBadge decision={outcome} />
        <button type="button" role="switch" aria-label="Allow OpenAI Codex SSO" aria-describedby="codex-access-policy"
          aria-checked={allowed} disabled={disabled} className="access-switch"
          onClick={() => {
            const saved = access.permissions.find(({ key }) => key === codexAccessPermission)?.effect ?? "inherit";
            stage([{ domain: "permissions", key: codexAccessPermission, value: saml ? saved : allowed ? "deny" : "allow" }]);
          }}><span /></button>
      </div>
      {saml && <small className="workspace-note">Save or reset this sign-in change before editing ordinary permissions.</small>}
    </div>
  );
}

function operationMatch(row: Row, needle: string) {
  if (!needle || row.primarySearch.includes(needle)) return false;
  return row.actions.some((action) => action.search.includes(needle));
}

function PermissionRow({ row, model, needle, filter, readOnly, initiallyOpen }: {
  row: Row; model: Model; needle: string; filter: AccessFilter; readOnly: boolean; initiallyOpen: boolean;
}) {
  const { base, listState } = useManagedUser();
  const { preview, draft, stage } = model;
  const { group, level, outcome, actions } = row;
  const [expanded, setExpanded] = useState(initiallyOpen);
  const [closedQuery, setClosedQuery] = useState("");
  const page = Boolean(group.path);
  const byName = operationMatch(row, needle);
  const match = byName || (!page && filter !== "All");
  const selection = filter + "/" + needle;
  const open = match ? selection !== closedQuery : expanded;
  const visibleActions = actions.filter((action) => (!byName || action.search.includes(needle)) &&
    (page || matchesDecision(action.decision, action.changed, filter)));
  const canManage = group.managementPermissions.length > 0;
  const exceptions = actions.filter(({ definition }) => draft.permissions[definition.key] === "deny").length;
  const allowed = actions.filter(({ decision }) => decision.allowed).length;
  const direct = draft.pages[row.key];
  const changeLevel = (value: Exclude<PagePermissionLevel, "mixed"> | "inherit") => {
    stage(levelInputs(group, value));
    if (value === "manage") setExpanded(true);
  };
  return (
    <div data-permission-page={row.key} data-permission-level={level} data-changed={row.changed || undefined} className="permission-group">
      <div className="access-row permission-row">
        <button type="button" className="permission-disclosure" aria-expanded={open}
          onClick={() => match ? setClosedQuery(open ? selection : "") : setExpanded(!open)}>
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <span className="access-name">
            <strong>{row.name}</strong>
            <small>{page ? (direct === "inherit" ? "Page inherits" : "Page · " + direct) : "Individual rules"}
              {level === "mixed" && " · Mixed"}{exceptions > 0 && " · " + exceptions + " denied"}
              {page && !canManage && " · No manage actions"}
            </small>
          </span>
        </button>
        {page
          ? <EffectiveResult row={row} data={preview} scope="permissions" />
          : <div className="access-name"><strong>{allowed} of {actions.length} allowed</strong>
              <small>{row.changed ? "Unsaved preview · " : ""}{row.key === "representative_mail" ? "Entry · " + resultLabel(outcome) : "Individual results"}</small>
            </div>}
        {page && !match ? (
          <div className="level-choices" role="group" aria-label={"Access level for " + row.name}>
            {levels.map(({ value, label }) => <button key={value} type="button" aria-label={label} aria-pressed={level === value}
              title={value === "manage" && !canManage ? "No management actions are defined" : label + " for this page and all its actions"}
              disabled={readOnly || (value === "manage" && !canManage)} onClick={() => changeLevel(value)}>
              {label}
            </button>)}
          </div>
        ) : <span className="admin-muted">{match ? "Matching actions" : "Expand to edit individual grants"}</span>}
      </div>
      {open && <div className="permission-actions">
        {page && <div className="action-summary">
          <div>
            <strong>{canManage ? allowed + " of " + actions.length + " actions available" : "This page has no management actions."}</strong>
            <p>{row.path} · {row.key}</p>
            {outcome.service && outcome.serviceKey && <p>Requires <Link className="admin-link" state={listState}
              to={base + "/services?key=" + encodeURIComponent(outcome.serviceKey)}>{serviceName(preview, outcome.serviceKey)}</Link> · {reasons[outcome.service.reason]}</p>}
          </div>
          {!match && <button className="secondary-button" type="button" disabled={readOnly} onClick={() => changeLevel("inherit")}>
            Inherit page and all {actions.length} actions
          </button>}
        </div>}
        {row.key === "representative_mail" && <p>Entry requires an individual grant or designated identity. Full feature access defaults to allowed only after entry is confirmed.</p>}
        {row.key === "service_rules" && <p>Direct service status takes precedence over these grants. <Link className="admin-link" state={listState} to={base + "/services"}>Review services</Link></p>}
        {visibleActions.map(({ definition, decision, grant, changed, saved }) => {
          const { key } = definition;
          const display = getPermissionDisplay(definition);
          return <div key={key} className="access-action" data-action={key}>
            <div className="access-name">
              <strong>{display.title}</strong><code>{key}</code>
              <small>{display.summary}</small>
            </div>
            <div>
              {changed && <span className="preview-label">Preview</span>} <ResultBadge decision={decision} />
              <small>{reasons[grant.reason]}{grant.reason !== decision.reason && " · " + describeDecision(preview, decision)}</small>
              {changed && <small>Saved · {resultLabel(saved)}</small>}
            </div>
            <label className="override-select"><span>Direct rule</span>
              <select aria-label={key + " direct rule"} disabled={readOnly} value={draft.permissions[key]}
                onChange={(event) => stage([{ domain: "permissions", key, value: event.target.value as LocalEffect }])}>
                <option value="inherit">Inherit</option><option value="allow">Allow</option><option value="deny">Deny</option>
              </select>
            </label>
          </div>;
        })}
      </div>}
    </div>
  );
}
