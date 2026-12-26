import { useEffect, useState } from "react";
import { ArrowRight, ChevronRight, Clock3, Mail, RefreshCw, ShieldCheck, UsersRound } from "lucide-react";
import { Link } from "react-router-dom";
import { LoadingBlock } from "../components/UiPrimitives";
import { AuditList } from "../components/AuditList";
import { formatUtc } from "../lib/adminAudit";
import { ApiClientError, apiRequest } from "../lib/api";
import type { AdminStats } from "../lib/types";

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validTotals(stats: AdminStats) {
  if (!stats || ![stats.totalUsers, stats.activeUsers, stats.proUsers, stats.pendingDeletionUsers,
    stats.adminUsers, stats.superAdminUsers, stats.ownerUsers, stats.totalMailAccounts, stats.usersWithMailAccounts,
    stats.usersWithoutMailAccounts, stats.enabledServicesCount].every(isCount) ||
      !Number.isFinite(stats.storageUsageMb) || typeof stats.canViewAudit !== "boolean") return false;
  if (!stats.canViewAudit) return true;
  return Array.isArray(stats.recentAuditLogs) && isCount(stats.roleEvents) && typeof stats.roleEventsFrom === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(stats.roleEventsFrom) && Number.isFinite(Date.parse(stats.roleEventsFrom)) &&
    new Date(stats.roleEventsFrom).toISOString().slice(0, 10) === stats.roleEventsFrom;
}

export function AdminPanel() {
  const [stats, setStats] = useState<AdminStats>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setStats(undefined);
    apiRequest<{ stats: AdminStats }>("/api/admin/stats", { signal: controller.signal }).then(({ stats }) => {
      if (controller.signal.aborted) return;
      if (!validTotals(stats)) throw new Error("Invalid totals");
      setStats(stats);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err instanceof ApiClientError ? err.message : "Account totals could not be read. Check your connection and retry.");
    });
    return () => controller.abort();
  }, [attempt]);

  const sync = stats?.mailAdminSyncStatus;
  const syncCounts = sync?.details as { created?: number; updated?: number; skipped?: number } | null;
  const syncSource = sync?.source === "mail_system_manual" ? "Manual import" : sync?.source === "mail_system" ? "Mail system" : "Unknown source";
  const syncTime = typeof sync?.lastSyncedAt === "string" ? formatUtc(sync.lastSyncedAt) : "Unknown";
  const metrics = stats && [
    { icon: UsersRound, label: "Users", count: stats.totalUsers, to: "/admin/users?excludeDeleted=1", note: stats.proUsers + " with the Pro role" },
    { icon: ShieldCheck, label: "Active users", count: stats.activeUsers, to: "/admin/users?status=active", note: "Account and global status active" },
    { icon: Mail, label: "Mailboxes", count: stats.totalMailAccounts, to: "/admin/mail", note: "Excludes deleted users and mailboxes" },
    { icon: UsersRound, label: "Users with mail", count: stats.usersWithMailAccounts, to: "/admin/users?mail=assigned", note: "Each linked user counted once" },
  ];
  return (
    <section className="page-section admin-overview">
      <div className="admin-section-title">
        <div><h1>Admin overview</h1><p>Accounts, access and recent activity</p></div>
        <div className="admin-inline">
          {stats?.canViewAudit && <Link className="admin-link" to="/admin/audit"><Clock3 size={15} /> Audit</Link>}
          <button className="secondary-button" type="button" onClick={() => setAttempt(attempt + 1)} disabled={!stats && !error}>
            <RefreshCw size={15} />{error ? "Retry" : "Refresh"}
          </button>
        </div>
      </div>
      {error ? <p role="alert" className="admin-notice danger">{error}</p> :
        !stats ? <LoadingBlock label="Loading account totals…" /> : <>
          <div className="admin-panel admin-metrics">
            {metrics?.map(({ icon: Icon, count, label, note, to }) =>
              <Link to={to} key={label}>
                <span><Icon size={16} />{label}</span>
                <strong>{count.toLocaleString()}</strong>
                <small>{note}</small>
              </Link>)}
          </div>
          <div className="overview-sections">
            <div className="admin-panel overview-links">
              <h2>Items to review</h2>
              <Link to="/admin/users?mail=unassigned"><span>Users without a mailbox</span><strong>{stats.usersWithoutMailAccounts}</strong><ChevronRight size={16} /></Link>
              <Link to="/admin/users?status=deletion_pending"><span>Pending deletion</span><strong>{stats.pendingDeletionUsers}</strong><ChevronRight size={16} /></Link>
              {stats.canViewAudit && stats.roleEvents !== null &&
                <Link to={"/admin/audit?event=roles&from=" + stats.roleEventsFrom}><span>Role events · last 7 days</span><strong>{stats.roleEvents}</strong><ChevronRight size={16} /></Link>}
              <Link to="/admin/mail-sync"><div><span>Last mail sync</span>
                {sync !== null && <small>{syncSource}
                  {isCount(syncCounts?.created) && isCount(syncCounts.updated) && isCount(syncCounts.skipped) ?
                    " · " + syncCounts.created + " created, " + syncCounts.updated + " updated, " + syncCounts.skipped + " skipped" : " · Result unavailable"}</small>}</div>
                <span>{sync === null ? "No recorded run" : syncTime}</span><ChevronRight size={16} /></Link>
            </div>
            <div className="admin-panel overview-links">
              <h2>System roles</h2>
              {[["admin", "Admin", stats.adminUsers], ["super_admin", "Super admin", stats.superAdminUsers], ["owner", "Owner", stats.ownerUsers]].map(([role, label, count]) =>
                <Link key={role} to={"/admin/users?excludeDeleted=1&systemRole=" + role}><span>{label}</span><strong>{count}</strong><ChevronRight size={16} /></Link>)}
              <p>{stats.enabledServicesCount.toLocaleString()} active service {stats.enabledServicesCount === 1 ? "override" : "overrides"} · {stats.storageUsageMb.toLocaleString()} MB recorded storage</p>
            </div>
          </div>
          {stats.canViewAudit && <div className="admin-panel">
            <div className="admin-section-title">
              <h2 className="admin-inline"><Clock3 size={17} /> Recent audit events</h2>
              <Link className="admin-link" to="/admin/audit">Search history <ArrowRight size={15} /></Link>
            </div>
            <AuditList logs={stats.recentAuditLogs} />
          </div>}
        </>}
    </section>
  );
}
