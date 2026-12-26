import {
  mailboxReadOnlyReason,
  mailboxRevision,
  mailConflict,
  matchingMailTarget,
  readMailPayload,
  requireMailAdmin,
  requireMailboxTarget,
  validateMailInput,
  writeMailbox,
} from "../../../../_shared/adminMail";
import { mailboxChanges, parseMailboxFields, type MailboxFields } from "../../../../_shared/adminMailValidation";
import { getUserById } from "../../../../_shared/db";
import { toPublicMailAccount } from "../../../../_shared/permissions";
import { ApiError, handleApi, jsonResponse } from "../../../../_shared/responses";
import type { Env, MailAccountRow } from "../../../../_shared/types";

async function loadMailAccount(db: D1Database, id: string) {
  const row = await db.prepare("SELECT * FROM mail_accounts WHERE id = ? LIMIT 1").bind(id).first<MailAccountRow>();
  if (!row || row.mail_status === "deleted") throw new ApiError("VALIDATION_ERROR", "Mailbox not found.", 404);
  return { ...toPublicMailAccount(row), mailStatus: row.mail_status };
}

export const onRequestGet: PagesFunction<Env> = async ({ env, request, params }) =>
  handleApi(request, async () => {
    const { user: actor, canEdit } = await requireMailAdmin(env, request, "view");
    const account = await loadMailAccount(env.DB, String(params.id || ""));
    const target = await getUserById(env.DB, account.userId);
    if (!target || target.status === "deleted" || target.global_status === "deleted") {
      throw new ApiError("VALIDATION_ERROR", "Main account not found.", 404);
    }
    return jsonResponse(request, {
      account: {
        ...account,
        user: { email: target.email, name: target.name },
        userUpdatedAt: target.updated_at,
        readOnlyReason: mailboxReadOnlyReason(actor.system_role, target.system_role, target.status, target.global_status),
      },
      canEdit,
    }, { headers: { "Cache-Control": "no-store" } });
  });

const columns: Record<keyof MailboxFields, string> = {
  mailAddress: "mail_address",
  displayName: "mail_display_name",
  mailStatus: "mail_status",
  mailboxQuotaMb: "mailbox_quota_mb",
  aliases: "aliases",
};

function changeMailbox(action: "update" | "delete"): PagesFunction<Env> {
  return ({ env, request, params }) => handleApi(request, async () => {
    const { user: actor } = await requireMailAdmin(env, request, "edit");
    const current = await loadMailAccount(env.DB, String(params.id || ""));
    const payload = action === "delete" && !request.body ? {} : await readMailPayload(request);
    const target = await requireMailboxTarget(env.DB, actor, current.userId, payload);
    if ("expectedUpdatedAt" in payload && payload.expectedUpdatedAt !== current.updatedAt) throw mailConflict();

    const changes = action === "delete"
      ? [{ field: "mailStatus" as const, before: current.mailStatus, after: "deleted" }]
      : mailboxChanges(current, validateMailInput(() => parseMailboxFields(payload, current)));
    if (!changes.length) {
      if (!Object.keys(columns).some((field) => field in payload)) {
        throw new ApiError("VALIDATION_ERROR", "No mailbox fields were provided.");
      }
      return jsonResponse(request, { account: current });
    }

    const assignments = changes.map(({ field }) => columns[field] + " = ?");
    const values = changes.map(({ after }) => Array.isArray(after) ? JSON.stringify(after) : after);
    const guard = matchingMailTarget(target, actor);
    const statement = env.DB.prepare(`UPDATE mail_accounts SET ${assignments.join(", ")}, updated_at = ?
      WHERE id = ? AND user_id = ? AND updated_at = ? AND mail_status != 'deleted' AND ${guard.sql}
      RETURNING *`)
      .bind(...values, mailboxRevision(current.updatedAt), current.id, target.id, current.updatedAt, ...guard.values);
    const account = await writeMailbox({
      db: env.DB, statement, request, actor, target, action, id: current.id,
      details: {
        changedFields: changes.map(({ field }) => field),
        changes: changes.filter(({ field }) => field === "mailStatus" || field === "mailboxQuotaMb"),
      },
    });
    return jsonResponse(request, action === "delete" ? { ok: true } : { account });
  });
}

export const onRequestPatch = changeMailbox("update");
export const onRequestDelete = changeMailbox("delete");
