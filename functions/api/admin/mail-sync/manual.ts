import { adminWriteGuard } from "../../../_shared/adminWriteGuard";
import { readMailPayload, requireMailAdmin, validateMailInput } from "../../../_shared/adminMail";
import { isMailRecord, parseReferenceImport } from "../../../_shared/adminMailValidation";
import { ApiError, handleApi, jsonResponse } from "../../../_shared/responses";
import { randomId } from "../../../_shared/security";
import type { Env } from "../../../_shared/types";

interface SyncLog {
  id: string;
  created_at: string;
  source: string;
  details: string | null;
}

const latestManual = `FROM admin_sync_logs
  WHERE source = 'mail_system_manual' AND action = 'manual_sync'
  ORDER BY created_at DESC, rowid DESC LIMIT 1`;

function importSummary(row: SyncLog) {
  let details: unknown;
  try {
    details = row.details ? JSON.parse(row.details) : null;
  } catch {
    // The last run is still known even when the historical counters are unreadable.
    details = null;
  }
  function count(key: string) {
    const value = isMailRecord(details) ? details[key] : null;
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  return {
    id: row.id, source: row.source, createdAt: row.created_at,
    created: count("created"), updated: count("updated"), skipped: count("skipped"),
    admins: count("admins"), supers: count("supers"),
  };
}

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { canEdit } = await requireMailAdmin(env, request, "view");
    const last = await env.DB.prepare(`SELECT id, created_at, source, details ${latestManual}`).first<SyncLog>();
    return jsonResponse(request, { lastRun: last ? importSummary(last) : null, canEdit },
      { headers: { "Cache-Control": "no-store" } });
  });

// Compare by address, like the original one-record-per-address import. A role
// change updates that reference and does not create a second identity.
const comparison = `WITH incoming AS (
    SELECT json_extract(value, '$.email') AS email, json_extract(value, '$.mailRole') AS role,
           json_extract(value, '$.name') AS name, json_extract(value, '$.id') AS new_id
    FROM json_each(?)
  ), compared AS (
    SELECT i.*, old.id AS existing_id,
      (old.mail_role IS NOT i.role OR old.display_name IS NOT i.name OR old.email IS NOT i.email) AS changed
    FROM incoming i LEFT JOIN mail_admin_sync old ON old.email = i.email COLLATE NOCASE
  )`;

export const onRequestPost: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { user: actor } = await requireMailAdmin(env, request, "edit");
    const { expectedLastRunId, ...payload } = await readMailPayload(request);
    if (expectedLastRunId != null && typeof expectedLastRunId !== "string") {
      throw new ApiError("VALIDATION_ERROR", "Invalid import revision.");
    }
    const rows = validateMailInput(() => parseReferenceImport(payload));
    const records = JSON.stringify(rows.map((row) => ({ ...row, id: randomId("mailsync") })));
    const now = new Date().toISOString();
    const id = randomId("sync");

    // Conditional admission and all writes form one transaction. An ambiguous
    // legacy role pair yields extra joined rows and blocks the whole import.
    const guard = adminWriteGuard(actor, ["admin:mail:view", "admin:mail:edit"]);
    const log = env.DB.prepare(`${comparison}
      INSERT INTO admin_sync_logs (id, source, action, details, created_at)
      SELECT ?, 'mail_system_manual', 'manual_sync', json_object(
        'created', SUM(existing_id IS NULL),
        'updated', SUM(existing_id IS NOT NULL AND changed),
        'skipped', SUM(existing_id IS NOT NULL AND NOT changed),
        'admins', SUM(role = 'admin'), 'supers', SUM(role = 'super')
      ), ?
      FROM compared
      HAVING COUNT(*) = ? AND (? = 0 OR (SELECT id ${latestManual}) IS ?) AND ${guard.sql}
      RETURNING id, source, details, created_at`)
      .bind(records, id, now, rows.length, expectedLastRunId === undefined ? 0 : 1, expectedLastRunId ?? null, ...guard.values);
    const write = env.DB.prepare(`${comparison}
      INSERT INTO mail_admin_sync (id, email, mail_role, display_name, source, synced_at)
      SELECT COALESCE(existing_id, new_id), email, role, name, 'mail_system_manual', ?
      FROM compared
      WHERE (existing_id IS NULL OR changed) AND EXISTS (SELECT 1 FROM admin_sync_logs WHERE id = ?)
      ON CONFLICT(id) DO UPDATE SET email = excluded.email, mail_role = excluded.mail_role,
        display_name = excluded.display_name, source = excluded.source, synced_at = excluded.synced_at`)
      .bind(records, now, id);
    const audit = env.DB.prepare(`INSERT INTO audit_logs
        (id, actor_user_id, action, resource_type, resource_id, details, ip, user_agent, created_at)
      SELECT ?, ?, 'mail_admin_sync.manual', 'mail_admin_sync', id,
        json_set(details, '$.importedAuthority', 'record_only', '$.mailRuntimeAuthority', 'mail_role', '$.result', 'success'),
        ?, ?, created_at FROM admin_sync_logs WHERE id = ?`)
      .bind(randomId("audit"), actor.id, request.headers.get("cf-connecting-ip"), request.headers.get("user-agent"), id);

    const [result] = await env.DB.batch<SyncLog>([log, write, audit]);
    if (!result.results.length) {
      throw new ApiError("VALIDATION_ERROR",
        "Access or reference records changed, or an address has conflicting stored roles. Review the latest import before retrying.", 409);
    }
    return jsonResponse(request, importSummary(result.results[0]));
  });
