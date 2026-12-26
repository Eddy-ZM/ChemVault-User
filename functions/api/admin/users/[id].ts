import { mailAuthority } from "../../../_shared/adminMail";
import { adminAuditSelect, canViewAudit, serializeAdminAudit, type AdminAuditRow } from "../../../_shared/adminAudit";
import { assertOtherAccount, checkAccountVersion, requireUserWrites, updateManagedUser } from "../../../_shared/adminUsers";
import { getUserById, toPublicUser } from "../../../_shared/db";
import {
  assertActorCanManageTarget,
  loadAccessSnapshot,
  loadUserMailAccount,
  requireAdmin,
} from "../../../_shared/permissions";
import { ApiError, handleApi, jsonResponse, readJson } from "../../../_shared/responses";
import type { AccessStatus, Env, PermissionEffect, UserRow } from "../../../_shared/types";
import { permanentlyDeleteUser, publicLifecycleServices } from "../../../_shared/userDeletion";

type DetailGrant = { key: string; effect?: PermissionEffect; status?: AccessStatus | string; created_at?: string };

async function buildUserDetail(db: D1Database, user: UserRow, actor: UserRow) {
  const [showAudit, { canView: showMail }] = await Promise.all([canViewAudit(db, actor), mailAuthority(db, actor)]);
  const deleted = user.status === "deleted" || user.global_status === "deleted";
  const [snapshot, mailAccount, mailCount, usage, auditRows, lifecycleJob] = await Promise.all([
    loadAccessSnapshot(db, user),
    deleted || !showMail ? null : loadUserMailAccount(db, user.id),
    deleted ? 0 : db.prepare("SELECT COUNT(*) AS total FROM mail_accounts WHERE user_id = ? AND mail_status != 'deleted'")
      .bind(user.id).first<number>("total"),
    db
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN service = 'extract' THEN amount ELSE 0 END), 0) AS ai_extraction,
          COALESCE(SUM(CASE WHEN service = 'files' AND action = 'storage_mb' THEN amount ELSE 0 END), 0) AS storage_mb,
          COALESCE(SUM(CASE WHEN action = 'api_request' THEN amount ELSE 0 END), 0) AS api_requests
         FROM usage_logs WHERE user_id = ?`,
      )
      .bind(user.id)
      .first<{ ai_extraction: number; storage_mb: number; api_requests: number }>(),
    showAudit ? db
      .prepare(`${adminAuditSelect} WHERE a.target_user_id = ? OR a.actor_user_id = ?
                ORDER BY a.created_at DESC, a.id DESC LIMIT 30`)
      .bind(user.id, user.id)
      .all<AdminAuditRow>() : null,
    db
      .prepare(
        `SELECT id, status, service_results_json, created_at, updated_at, completed_at
         FROM lifecycle_jobs
         WHERE subject_user_id = ? AND action = 'delete'
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .bind(user.id)
      .first<{
        id: string;
        status: "running" | "completed" | "failed";
        service_results_json: string;
        created_at: string;
        updated_at: string;
        completed_at: string | null;
      }>(),
  ]);

  return {
    user: { ...toPublicUser(user), mailCount },
    mailAccount,
    canViewMail: showMail,
    mailCount,
    permissions: snapshot.userPermissions.map((grant: DetailGrant) => ({ key: grant.key, effect: grant.effect })),
    rolePermissions: snapshot.rolePermissions.map((grant: DetailGrant) => ({ key: grant.key, effect: grant.effect })),
    services: snapshot.services.map((grant: DetailGrant) => ({ serviceKey: grant.key, status: grant.status })),
    pages: snapshot.pages.map((grant: DetailGrant) => ({ pageKey: grant.key, status: grant.status })),
    usage: {
      aiExtractionCreditsUsed: Number(usage?.ai_extraction || 0),
      storageUsedMb: Number(usage?.storage_mb || 0),
      apiRequestsThisMonth: Number(usage?.api_requests || 0),
    },
    canViewAudit: showAudit,
    auditLogs: (auditRows?.results || []).map(serializeAdminAudit),
    lifecycleJob: lifecycleJob
      ? {
          id: lifecycleJob.id,
          status: lifecycleJob.status,
          services: publicLifecycleServices(lifecycleJob.service_results_json),
          createdAt: lifecycleJob.created_at,
          updatedAt: lifecycleJob.updated_at,
          completedAt: lifecycleJob.completed_at,
        }
      : null,
  };
}

export const onRequestGet: PagesFunction<Env> = async ({ env, request, params }) =>
  handleApi(request, async () => {
    const { user: actor } = await requireAdmin(env, request);
    const target = await getUserById(env.DB, String(params.id || ""));
    if (!target) throw new ApiError("VALIDATION_ERROR", "User not found.", 404);
    return jsonResponse(request, await buildUserDetail(env.DB, target, actor), { headers: { "Cache-Control": "no-store" } });
  });

export const onRequestPatch: PagesFunction<Env> = async ({ env, request, params }) =>
  handleApi(request, async () => {
    const { user: actor } = await requireAdmin(env, request);
    const target = await getUserById(env.DB, String(params.id || ""));
    if (!target) throw new ApiError("VALIDATION_ERROR", "User not found.", 404);

    const updated = await updateManagedUser(env, request, actor, target, await readJson(request), "user");
    return jsonResponse(request, await buildUserDetail(env.DB, updated, actor));
  });

export const onRequestDelete: PagesFunction<Env> = async ({ env, request, params }) =>
  handleApi(request, async () => {
    const { user: actor } = await requireAdmin(env, request);
    const target = await getUserById(env.DB, String(params.id || ""));
    if (!target) throw new ApiError("VALIDATION_ERROR", "User not found.", 404);

    assertOtherAccount(actor, target);
    assertActorCanManageTarget({ actor, target, action: "delete" });
    await requireUserWrites(env, actor, ["admin:users:delete"]);
    if (request.body) checkAccountVersion(target, await readJson(request));
    if (target.status === "deleted" || target.global_status === "deleted") {
      throw new ApiError("VALIDATION_ERROR", "This account is already deleted.", 409);
    }

    const forceLocal = target.status === "deletion_pending" || target.global_status === "deletion_pending";
    const { deletedUser, lifecycleJob, forcedLocalDeletion } = await permanentlyDeleteUser({
      env,
      request,
      actorUserId: actor.id,
      target,
      action: "admin_delete",
      forceLocal,
      adminActor: actor,
    });
    const deleted = lifecycleJob.status === "completed" || forcedLocalDeletion;

    return jsonResponse(
      request,
      {
        ok: deleted,
        pending: !deleted,
        deletedUser,
        lifecycleJobId: lifecycleJob.id,
        lifecycleStatus: lifecycleJob.status,
        forcedLocalDeletion,
      },
      { status: deleted ? 200 : 202 },
    );
  });
