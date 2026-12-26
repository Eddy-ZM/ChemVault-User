import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { type LocalPageStatus } from "../lib/adminAccess";
import { AccessReview, AccessWarning, useAccessEditor } from "./AccessReview";
import { catalogRows, EffectiveResult, useAccessFilter } from "./EffectiveAccess";
import { useManagedUser } from "./ManagedUser";

const statuses = ["inherit", "active", "disabled", "suspended"] as const;
const options = statuses.map((status) => <option key={status} value={status}>{status[0].toUpperCase() + status.slice(1)}</option>);

export function AccessStatusEditor({ domain }: { domain: "pages" | "services" }) {
  const { base, listState } = useManagedUser();
  const model = useAccessEditor(domain);
  const { access, preview, draft, locked, stage } = model;
  const { controls, visible } = useAccessFilter(catalogRows(access, preview, domain), domain, true, model.search);
  const [bulk, setBulk] = useState<LocalPageStatus | "">("");
  const pages = domain === "pages";
  const privileged = ["owner", "super_admin"].includes(access.systemRole);
  const readOnly = privileged || locked;

  return (
    <>
      <div className="admin-section-title">
        <div>
          <h2>{pages ? "Page access" : "Service access"}</h2>
          <p>Inherit removes a direct override. {pages ? "A page also needs its service. Individual actions are managed in Permissions."
            : "A disabled or suspended service blocks its pages, even when their permissions allow access."}</p>
        </div>
      </div>
      <AccessWarning model={model} />
      {privileged && <p className="admin-notice">Owner and super admin access takes precedence over individual overrides. These controls are read only.</p>}
      <div className="admin-panel access-table">
        {controls}
        {visible.length > 0 && <>
          <div className="access-batch">
            <h3>Effective access · policy</h3>
            {!readOnly && <div>
              <select aria-label={"Bulk status for visible " + domain} value={bulk}
                onChange={(event) => setBulk(event.target.value as LocalPageStatus | "")}>
                <option value="">Choose status…</option>{options}
              </select>
              <button type="button" className="secondary-button" disabled={!bulk}
                onClick={() => {
                  if (bulk) stage(visible.map(({ key }) => ({ domain, key, value: bulk })));
                  setBulk("");
                }}>
                Apply to {visible.length} shown
              </button>
            </div>}
          </div>
          {visible.map((row) => {
            const key = row.key;
            const grant = pages ? "page:" + key + ":view" : "service:" + key + ":access";
            const definition = access.definitions.some((entry) => entry.key === grant);
            return <div key={key} className="access-row access-status-row" data-access-key={key} data-changed={row.changed || undefined}>
              <div className="access-name">
                <strong>{row.name}</strong>
                <small>{row.category && row.category + " · "}{key}</small>
              </div>
              <EffectiveResult row={row} data={preview} scope={domain} />
              <label className="override-select">
                <span>Direct status</span>
                <select value={draft[domain][key]} disabled={readOnly} aria-label={row.name + " direct status"}
                  onChange={(event) => stage([{ domain, key, value: event.target.value as LocalPageStatus }])}>{options}</select>
              </label>
              {definition && <Link className="admin-link access-grant" state={listState} to={base + (pages ? "/permissions?group=" + encodeURIComponent(key) : "/permissions?key=" + encodeURIComponent(grant))}>
                {pages ? "View actions" : "Entry grant"} <ArrowUpRight size={14} aria-hidden="true" />
              </Link>}
            </div>;
          })}
        </>}
      </div>
      {!pages && <p className="admin-muted">ChemVault Mail decides sign-in, sending and receiving from the Mail role. Its runtime access is unknown here. Representative Mail has separate entry and feature rules in Permissions.</p>}
      <AccessReview model={model} />
    </>
  );
}
