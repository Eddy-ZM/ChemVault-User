import { requireMailAdmin } from "../../../_shared/adminMail";
import { writeAuditLog } from "../../../_shared/permissions";
import { handleApi, jsonResponse } from "../../../_shared/responses";
import type { Env } from "../../../_shared/types";

export const onRequestPost: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { user: actor } = await requireMailAdmin(env, request, "edit");

    await writeAuditLog({
      env,
      request,
      actorUserId: actor.id,
      action: "mail_admin_sync.run_requested",
      resourceType: "mail_admin_sync",
      details: { result: "unavailable" },
    });

    return jsonResponse(request, {
      status: "todo",
      message: "Automatic Mail reference imports are unavailable.",
      requiredEnv: [],
    });
  });
