import { useRef, useState, type RefObject } from "react";
import { ArrowUpRight, Ban, Check, CircleAlert, Search, X } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { evaluateAccessPath, type AccessPathDecision } from "../../functions/_shared/accessPolicy";
import { describeDecision, entryNote, reasons, resultLabel, serviceName, type AccessSnapshot } from "../lib/adminAccess";
import { useManagedUser } from "./ManagedUser";

export interface AccessRow {
  key: string;
  name: string;
  category: string;
  search: string;
  current: AccessPathDecision;
  outcome: AccessPathDecision;
  changed: boolean;
  primarySearch?: string;
  nestedResults?: { decision: AccessPathDecision; changed: boolean; search: string }[];
}

export function catalogRows(access: AccessSnapshot, preview: AccessSnapshot, scope: "pages" | "services"): AccessRow[] {
  const pages = scope === "pages";
  const entries = pages ? access.pageGroups : access.serviceCatalog;
  return entries.map(({ key, name, path }) => {
    const input = pages ? { page: key } : { service: key };
    const current = evaluateAccessPath(access, input);
    const outcome = evaluateAccessPath(preview, input);
    const before = pages ? access.pageAccess.find((item) => item.pageKey === key)?.status
      : access.serviceAccess.find((item) => item.serviceKey === key)?.status;
    const after = pages ? preview.pageAccess.find((item) => item.pageKey === key)?.status
      : preview.serviceAccess.find((item) => item.serviceKey === key)?.status;
    const category = pages && outcome.serviceKey ? serviceName(access, outcome.serviceKey) : "";
    return {
      key, name, category, current, outcome, changed: before !== after,
      search: [key, name, path, category, after ?? "inherit", resultLabel(outcome), describeDecision(preview, outcome), entryNote(preview, key, outcome)].join(" "),
    };
  });
}

export function isBlocked(decision: AccessPathDecision) {
  return !decision.allowed && (decision.blockedBy === "account" || decision.blockedBy === "mailbox" ||
    decision.blockedBy === "service" || decision.reason === "page_disabled");
}

const filters = ["All", "Blocked", "Changed", "Allowed", "Denied"] as const;
export type AccessFilter = typeof filters[number];
export function matchesDecision(decision: AccessPathDecision, changed: boolean, filter: AccessFilter) {
  switch (filter) {
    case "All": return true;
    case "Changed": return changed;
    case "Blocked": return isBlocked(decision);
    case "Allowed": return decision.allowed === true;
    case "Denied": return decision.allowed === false && (!isBlocked(decision) ||
      ["service_disabled", "page_disabled", "denied_by_role_permission", "denied_by_user_permission"].includes(decision.reason));
  }
}

function matches(row: AccessRow, filter: AccessFilter, needle: string) {
  if (!row.nestedResults?.length) return matchesDecision(row.outcome, row.changed, filter);
  const matchGroup = !needle || row.primarySearch?.includes(needle);
  return row.nestedResults.some((item) => (matchGroup || item.search.includes(needle)) &&
    matchesDecision(item.decision, item.changed, filter));
}

export function useAccessFilter<T extends AccessRow>(rows: T[], unit: string, editable = true, editorSearch?: RefObject<HTMLInputElement>) {
  const localSearch = useRef<HTMLInputElement>(null);
  const search = editorSearch ?? localSearch;
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<AccessFilter>(() => params.get("filter") === "blocked" ? "Blocked" : "All");
  const [focused, setFocused] = useState(() => params.get("group") ?? "");
  const [query, setQuery] = useState(() => params.get("key") ?? "");
  const [category, setCategory] = useState("");
  const needle = query.trim().toLowerCase();
  const categories = Array.from(new Set(rows.map((row) => row.category).filter(Boolean))).sort();
  const searched = rows.filter((row) => (!focused || row.key === focused) && (!category || row.category === category) &&
    (!needle || row.search.toLowerCase().includes(needle)));
  const visible = searched.filter((row) => matches(row, filter, needle));
  const clear = () => {
    setFocused(""); setQuery(""); setCategory(""); setFilter("All");
    search.current?.focus();
  };
  const controls = (
    <div className="access-controls">
      <div className="access-find">
        {focused && <span className="preview-label">{rows.find((row) => row.key === focused)?.name ?? "Selected group"}</span>}
        <label className="admin-search">
          <Search size={16} aria-hidden="true" />
          <input ref={search} type="search" aria-label={"Search " + unit} placeholder={"Search " + unit + ", keys or access results"}
            value={query} onChange={(event) => { setFocused(""); setQuery(event.target.value); }} />
        </label>
        {categories.length > 1 && <select aria-label="Filter by category" value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="">All categories</option>
          {categories.map((label) => <option key={label}>{label}</option>)}
        </select>}
        {(focused || needle || category || filter !== "All") && <button type="button" className="admin-link" onClick={clear}><X size={15} /> Clear filters</button>}
      </div>
      <div className="access-counts" role="group" aria-label={"Filter " + unit + " by effective access"}>
        {filters.filter((option) => editable || option !== "Changed").map((option) => (
          <button key={option} type="button" aria-pressed={filter === option}
            onClick={() => setFilter(filter === option ? "All" : option)}>
            {option} <span>{searched.filter((row) => matches(row, option, needle)).length}</span>
          </button>
        ))}
        <span role="status">{visible.length} of {rows.length} {unit} · Filters can overlap</span>
      </div>
      {!visible.length && <div className="admin-empty">
        <strong>No {unit} match these filters.</strong>
        <p>Try another name, technical key or access result.</p>
        <button type="button" className="secondary-button" onClick={clear}>Show all {unit}</button>
      </div>}
    </div>
  );
  return { query, needle, visible, controls, clear, filter, category, focused };
}

export function ResultBadge({ decision }: { decision: AccessPathDecision }) {
  const Icon = decision.allowed ? Check : isBlocked(decision) ? CircleAlert : Ban;
  return (
    <span className={"access-badge " + (decision.allowed ? "positive" : isBlocked(decision) ? "blocked" : "negative")}>
      <Icon size={13} aria-hidden="true" />{resultLabel(decision)}
    </span>
  );
}

export function EffectiveResult({ row, data, scope, expanded = false }: {
  row: AccessRow; data: AccessSnapshot; scope: "services" | "pages" | "permissions" | "overview"; expanded?: boolean;
}) {
  const { base, listState } = useManagedUser();
  const { current, outcome, changed } = row;
  const service = outcome.serviceKey;
  const serviceBlocked = outcome.blockedBy === "service";
  const target = serviceBlocked && service && scope !== "services" && data.serviceCatalog.some((s) => s.key === service)
    ? "/services?key=" + encodeURIComponent(service)
    : outcome.blockedBy === "account" && scope !== "overview" ? ""
    : outcome.reason === "page_disabled" && scope !== "pages" ? "/pages?key=" + encodeURIComponent(row.key) : null;
  const showSource = outcome.page && (expanded || serviceBlocked);
  return (
    <div className="effective-result">
      <div className="access-line">
        {changed && <span className="preview-label">Preview</span>}
        <ResultBadge decision={outcome} />
        {showSource && <span className="grant-note">{outcome.page?.allowed ? "Page allowed" : reasons[outcome.page!.reason]}</span>}
      </div>
      <div className="access-explain">
        {target !== null ? <Link className="admin-link" to={base + target} state={listState}>
          {describeDecision(data, outcome)} <ArrowUpRight size={13} aria-hidden="true" />
        </Link> : <span>{describeDecision(data, outcome)}</span>}
        {changed && <span>Saved · {resultLabel(current)}</span>}
        <span className="entry-note">{entryNote(data, row.key, outcome)}</span>
      </div>
    </div>
  );
}
