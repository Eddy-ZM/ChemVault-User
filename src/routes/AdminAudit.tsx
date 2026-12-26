import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AuditList } from "../components/AuditList";
import { useManagedUser } from "../components/ManagedUser";
import { LoadingBlock } from "../components/UiPrimitives";
import { apiRequest, ApiClientError } from "../lib/api";
import type { AuditLog } from "../lib/types";

interface AuditResponse { events: AuditLog[]; total: number; page: number; pageSize: number }
const empty = { q: "", event: "", from: "", until: "" };

export function AdminAudit() {
  return <section className="page-section"><AuditSearch /></section>;
}

export function UserAudit() {
  const { detail, listState } = useManagedUser();
  if (!detail.canViewAudit) return <p className="admin-notice">Audit access is required.</p>;
  return <AuditSearch userId={detail.user.id} userListKey={listState.userListKey} />;
}

function AuditSearch({ userId, userListKey }: { userId?: string; userListKey?: string }) {
  const [params] = useSearchParams();
  const [form, setForm] = useState(() => ({ ...empty,
    event: params.get("event") === "roles" ? "roles" : "", from: params.get("from") || "",
  }));
  const [filters, setFilters] = useState(form);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AuditResponse>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ ...filters, page: String(page) });
    if (userId) query.set("userId", userId);
    setError("");
    setData(undefined);
    apiRequest<AuditResponse>("/api/admin/audit?" + query, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(result?.events) || result.page !== page || !Number.isSafeInteger(result.total) ||
          result.total < result.events.length || !Number.isSafeInteger(result.pageSize) || result.pageSize <= 0 ||
          result.events.length > result.pageSize) throw new Error("Invalid audit response");
      const available = Math.max(0, result.total - (page - 1) * result.pageSize);
      if (result.events.length !== Math.min(available, result.pageSize)) throw new Error("Incomplete audit results");
      if (page > 1 && !result.events.length) {
        setPage(Math.max(1, Math.ceil(result.total / result.pageSize)));
        return;
      }
      setData(result);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err instanceof ApiClientError ? err.message : "Could not load audit events. Check your connection.");
    });
    return () => controller.abort();
  }, [filters, page, attempt, userId]);

  const Heading = userId ? "h2" : "h1";
  return (
    <>
      <div className="admin-section-title">
        <div><Heading>Audit history</Heading>
          <p>{userId ? "Events for this user as actor or target." : "Search all recorded events by actor, target, event or UTC date."}</p>
        </div>
      </div>
      <div className="admin-panel">
        <form className="audit-filters" onSubmit={(event) => { event.preventDefault(); setFilters({ ...form }); setPage(1); }}>
          <label>Actor or target<input type="search" placeholder="Name or ID" value={form.q} maxLength={170}
            onChange={(event) => setForm({ ...form, q: event.target.value })} /></label>
          <label>Event<input type="search" placeholder="e.g. user.update" value={form.event}
            onChange={(event) => setForm({ ...form, event: event.target.value })} /></label>
          <label>From (UTC)<input type="date" value={form.from} max={form.until}
            onChange={(event) => setForm({ ...form, from: event.target.value })} /></label>
          <label>Through (UTC)<input type="date" value={form.until} min={form.from}
            onChange={(event) => setForm({ ...form, until: event.target.value })} /></label>
          <div>
            <button type="submit" className="primary-button">Search</button>
            <button type="button" className="secondary-button" onClick={() => { setForm(empty); setFilters({ ...empty }); setPage(1); }}>Clear</button>
          </div>
        </form>
        {error ? <div className="admin-notice danger" role="alert">{error}<button className="secondary-button" onClick={() => setAttempt(attempt + 1)}>Retry</button></div>
          : !data ? <LoadingBlock label="Loading audit history…" />
          : <>
            <AuditList logs={data.events} userListKey={userListKey} />
            <div className="admin-pager">
              <p role="status">{data.total ? (page - 1) * data.pageSize + 1 : 0}–{(page - 1) * data.pageSize + data.events.length} of {data.total} events</p>
              <button className="secondary-button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button className="secondary-button" disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          </>}
      </div>
    </>
  );
}
