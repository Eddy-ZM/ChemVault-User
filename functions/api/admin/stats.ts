import { adminAuditSelect, canViewAudit, roleEventWhere, safeAuditDetails, serializeAdminAudit, type AdminAuditRow } from "../../_shared/adminAudit";
import { requireAdmin } from "../../_shared/permissions";
import { handleApi, jsonResponse } from "../../_shared/responses";
import type { Env } from "../../_shared/types";

interface Counts {
  totalUsers: number;
  activeUsers: number;
  pendingDeletionUsers: number;
  proUsers: number;
  adminUsers: number;
  superAdminUsers: number;
  ownerUsers: number;
  totalMailAccounts: number;
  usersWithMailAccounts: number;
  usersWithoutMailAccounts: number;
  storageUsageMb: number;
  enabledServicesCount: number;
}

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { user } = await requireAdmin(env, request);
    const showAudit = await canViewAudit(env.DB, user);
    const from = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    const [counts, events, sync, roles] = await Promise.all([
      env.DB.prepare(`WITH accounts AS (
          SELECT id, role, system_role, status, COALESCE(global_status, status) AS global_status
          FROM users WHERE status != 'deleted' AND COALESCE(global_status, status) != 'deleted'
        ), mail AS (
          SELECT m.user_id, COUNT(*) AS n FROM mail_accounts m
          JOIN accounts ON accounts.id = m.user_id
          WHERE m.mail_status != 'deleted' GROUP BY m.user_id
        )
        SELECT COUNT(*) AS totalUsers,
          COUNT(CASE WHEN status = 'active' AND global_status = 'active' THEN 1 END) AS activeUsers,
          COUNT(CASE WHEN 'deletion_pending' IN (status, global_status) THEN 1 END) AS pendingDeletionUsers,
          COUNT(CASE WHEN role = 'pro' THEN 1 END) AS proUsers,
          COUNT(CASE WHEN system_role = 'admin' THEN 1 END) AS adminUsers,
          COUNT(CASE WHEN system_role = 'super_admin' THEN 1 END) AS superAdminUsers,
          COUNT(CASE WHEN system_role = 'owner' THEN 1 END) AS ownerUsers,
          COALESCE(SUM(mail.n), 0) AS totalMailAccounts,
          COUNT(mail.user_id) AS usersWithMailAccounts,
          COUNT(*) - COUNT(mail.user_id) AS usersWithoutMailAccounts,
          (SELECT COALESCE(SUM(amount), 0) FROM usage_logs WHERE service = 'files' AND action = 'storage_mb') AS storageUsageMb,
          (SELECT COUNT(*) FROM service_access s JOIN accounts u ON s.user_id = u.id WHERE s.status = 'active') AS enabledServicesCount
        FROM accounts LEFT JOIN mail ON mail.user_id = accounts.id`).first<Counts>(),
      showAudit ? env.DB.prepare(`${adminAuditSelect} ORDER BY a.created_at DESC, a.id DESC LIMIT 10`).all<AdminAuditRow>() : null,
      env.DB.prepare(`SELECT created_at, source, details FROM admin_sync_logs WHERE source GLOB 'mail_system*'
                      ORDER BY created_at DESC, rowid DESC LIMIT 1`).first<{ created_at: string; source: string; details: string | null }>(),
      showAudit ? env.DB.prepare(`SELECT COUNT(*) AS total FROM audit_logs a WHERE a.created_at >= ? AND ${roleEventWhere}`)
        .bind(from).first<number>("total") : null,
    ]);
    if (!counts) throw new Error("Account totals unavailable");
    return jsonResponse(request, {
      stats: {
        ...counts,
        canViewAudit: showAudit,
        roleEvents: roles,
        roleEventsFrom: from,
        recentAuditLogs: (events?.results ?? []).map(serializeAdminAudit),
        mailAdminSyncStatus: sync
          ? { lastSyncedAt: sync.created_at, source: sync.source, details: safeAuditDetails(sync.details) }
          : null,
      },
    });
  });
