import { writeDefinition } from "../../../_shared/adminDefinitions";
import { isMailRoleManagedPermissionKey, requireAdmin } from "../../../_shared/permissions";
import { ApiError, handleApi, jsonResponse, readJson } from "../../../_shared/responses";
import type { Env, PermissionDefinition } from "../../../_shared/types";

export const onRequestPatch: PagesFunction<Env> = async ({ env, request, params }) =>
  handleApi(request, async () => {
    const { user: actor } = await requireAdmin(env, request);
    const id = String(params.id || "");
    const payload = (await readJson(request)) as { name?: unknown; description?: unknown; category?: unknown; expectedDescription?: unknown };
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new ApiError("VALIDATION_ERROR", "Provide permission fields.", 400);
    }
    const current = await env.DB.prepare(`SELECT * FROM permissions WHERE id = ? LIMIT 1`).bind(id).first<PermissionDefinition>();
    if (!current) throw new ApiError("VALIDATION_ERROR", "Permission not found.", 404);
    if (isMailRoleManagedPermissionKey(current.key)) {
      throw new ApiError("VALIDATION_ERROR", "Mail runtime permissions follow Mail role assignment and cannot be managed in User Center.", 400);
    }

    if (Object.hasOwn(payload, "expectedDescription") && current.description !== payload.expectedDescription) {
      throw new ApiError("VALIDATION_ERROR", "This definition changed. Review the latest description before saving.", 409);
    }
    const name = typeof payload.name === "string" && payload.name.trim() ? payload.name.trim().slice(0, 180) : current.name;
    const description =
      typeof payload.description === "string" ? payload.description.trim().slice(0, 500) || null : current.description;
    const category =
      typeof payload.category === "string" && payload.category.trim() ? payload.category.trim().slice(0, 80) : current.category;

    const permission = await writeDefinition(env.DB, request, actor, { ...current, name, description, category }, current);
    return jsonResponse(request, { permission });
  });
