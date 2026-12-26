import { getUserById } from "../../../_shared/db";
import { readQtmStatusProof } from "../../../_shared/handoff";
import { qtmAccessActive } from "../../../_shared/qtmSession";
import { ApiError, handleApi, jsonResponse } from "../../../_shared/responses";
import type { Env } from "../../../_shared/types";

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const auth = request.headers.get("Authorization") || "";
    const proof = await readQtmStatusProof(env, auth.match(/^Bearer ([\w.-]+)$/i)?.[1] || "");
    if (!proof || new URL(request.url).search) throw new ApiError("UNAUTHORIZED", "Invalid status proof.", 401);
    const user = await getUserById(env.DB, proof.sub);
    if (!user || user.id !== proof.sub || !(await qtmAccessActive(env, user, proof.tag))) {
      throw new ApiError("FORBIDDEN", "QTM access is restricted.", 403);
    }
    return jsonResponse(request, { allowed: true, subject: user.id }, { headers: { "Cache-Control": "no-store" } });
  });
