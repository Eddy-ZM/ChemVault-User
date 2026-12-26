import { updateManagedUser } from "../../../../_shared/adminUsers";
import { getUserById, toPublicUser } from "../../../../_shared/db";
import { requireAdmin } from "../../../../_shared/permissions";
import { ApiError, handleApi, jsonResponse, readJson } from "../../../../_shared/responses";
import type { Env } from "../../../../_shared/types";

export const onRequestPatch: PagesFunction<Env> = async ({ env, request, params }) =>
  handleApi(request, async () => {
    const { user: actor } = await requireAdmin(env, request);
    const target = await getUserById(env.DB, String(params.id || ""));
    if (!target) throw new ApiError("VALIDATION_ERROR", "User not found.", 404);
    const user = await updateManagedUser(env, request, actor, target, await readJson(request), "status");
    return jsonResponse(request, { user: toPublicUser(user) });
  });
