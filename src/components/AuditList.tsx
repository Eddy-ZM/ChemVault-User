import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import { auditSummary, formatUtc } from "../lib/adminAudit";
import type { AuditLog } from "../lib/types";

export function AuditList({ logs, userListKey }: { logs: AuditLog[] | undefined; userListKey?: string }) {
  const [opened, setOpened] = useState("");
  if (!Array.isArray(logs)) return <p className="admin-notice" role="status">Audit events are unavailable. Refresh to try again.</p>;
  if (!logs.length) return <p className="admin-empty">No audit events found.</p>;
  // A malformed legacy record must not hide its neighbors in any of the three views.
  const readable = logs.filter(log => typeof log?.id === "string" && log.id &&
    [log.action, log.createdAt, log.actorName, log.actorUserId, log.targetName, log.targetUserId, log.resourceType, log.resourceId]
      .every(value => value == null || typeof value === "string"));
  return (
    <div className="audit-list">
      {readable.length !== logs.length && <p className="admin-notice" role="status">Some audit events could not be displayed.</p>}
      <div className="audit-columns" aria-hidden="true">
        <span>Event</span><span>Actor</span><span>Target</span><span>Result</span><span>Time (UTC)</span>
      </div>
      {readable.map((log) => {
        const { title, changes, snapshot, hasSnapshot, result, actor, target } = auditSummary(log);
        const open = log.id === opened;
        return (
          <div key={log.id} className="audit-entry">
            <button className="audit-columns" type="button" aria-expanded={open} onClick={() => setOpened(open ? "" : log.id)}>
              <span>{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}<strong>{title}</strong></span>
              <span><small>Actor</small>{actor}</span>
              <span><small>Target</small>{target}</span>
              <span data-result={result}><small>Result</small>{result}</span>
              <time dateTime={log.createdAt}>{formatUtc(log.createdAt).replace(" UTC", "")}<small> UTC</small></time>
            </button>
            {open && <div className="audit-detail">
              <div className="audit-links">
                <span>Actor · {actor} {log.actorUserId && <code>{log.actorUserId}</code>}</span>
                <span>Target · {log.targetName && log.targetUserId ?
                  <Link className="admin-link" to={"/admin/users/" + encodeURIComponent(log.targetUserId)} state={{ userListKey }}>{target}</Link> : target}
                  {" "}{log.targetUserId && <code>{log.targetUserId}</code>}</span>
              </div>
              {changes.length > 0 && <div>
                <h4>Recorded changes</h4>
                <ul className="change-list">{changes.map(({ field, before, after }, i) =>
                  <li key={i}><span>{field}</span><span>{before} → <strong>{after}</strong></span></li>)}</ul>
              </div>}
              {hasSnapshot && <div>
                <h4>Recorded configuration</h4>
                {!changes.length && <p>No before-and-after comparison was recorded.</p>}
                <ul className="change-list">{snapshot.map(({ label, value }, i) =>
                  <li key={i}><span>{label}</span><strong>{value}</strong></li>)}</ul>
              </div>}
              {!hasSnapshot && !changes.length && <p>No additional configuration was recorded or is available to display.</p>}
              <details><summary>Technical details</summary>
                <pre>{JSON.stringify({ event: log.action, id: log.id, resource: log.resourceType, resourceId: log.resourceId, details: log.details }, null, 2)}</pre>
              </details>
            </div>}
          </div>
        );
      })}
    </div>
  );
}
