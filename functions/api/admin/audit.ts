import { adminAuditSelect, canViewAudit, roleEventWhere, serializeAdminAudit, type AdminAuditRow } from "../../_shared/adminAudit";
import { requireAdmin } from "../../_shared/permissions";
import { ApiError, handleApi, jsonResponse } from "../../_shared/responses";
import type { Env } from "../../_shared/types";

function invalid(message: string): never { throw new ApiError("VALIDATION_ERROR", message, 400); }

function dateOnly(value: string) {
  if (!value) return "";
  const date = new Date(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) {
    invalid("Choose a valid UTC date.");
  }
  return value;
}

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { user } = await requireAdmin(env, request);
    if (!await canViewAudit(env.DB, user)) throw new ApiError("FORBIDDEN", "Audit access is required.", 403);
    const params = new URL(request.url).searchParams;
    const query = params.get("q")?.trim().toLowerCase();
    const event = params.get("event")?.trim().toLowerCase();
    const userId = params.get("userId")?.trim();
    const from = dateOnly(params.get("from") || "");
    const until = dateOnly(params.get("until") || "");
    if (from && until && from > until) invalid("The end date must be on or after the start date.");
    const page = Number(params.get("page") ?? "1");
    const pageSize = 25;
    const offset = (page - 1) * pageSize;
    if (page < 1 || !Number.isSafeInteger(page) || !Number.isSafeInteger(offset)) invalid("Invalid audit page.");
    const parts: string[] = [];
    const values: string[] = [];
    if (userId) {
      parts.push("(a.target_user_id = ? OR a.actor_user_id = ?)");
      values.push(userId, userId);
    }
    if (query) {
      const columns = ["a.target_user_id", "a.actor_user_id", "a.resource_id", "actor.name", "target.name"];
      parts.push("(" + columns.map((field) => "instr(lower(" + field + "), ?) > 0").join(" OR ") + ")");
      values.push(...columns.map(() => query));
    }
    if (event === "roles") {
      parts.push(roleEventWhere);
    } else if (event) {
      parts.push("instr(lower(replace(a.action, '.', ' ')), ?) > 0");
      values.push(event.replace(/\./g, " "));
    }
    if (from) { parts.push("a.created_at >= ?"); values.push(from); }
    if (until) { parts.push("a.created_at < date(?, '+1 day')"); values.push(until); }
    const sql = adminAuditSelect + (parts.length ? " WHERE " + parts.join(" AND ") : "");
    const [count, rows] = await env.DB.batch([
      env.DB.prepare("SELECT COUNT(*) AS total FROM (" + sql + ")").bind(...values),
      env.DB.prepare(sql + " ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?").bind(...values, pageSize, offset),
    ]) as [D1Result<{ total: number }>, D1Result<AdminAuditRow>];
    return jsonResponse(request, { page, pageSize, total: count.results[0].total, events: rows.results.map(serializeAdminAudit) });
  });
