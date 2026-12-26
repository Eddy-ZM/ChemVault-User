import { describe, expect, it } from "vitest";
import { safeAuditDetails, serializeAdminAudit } from "../functions/_shared/adminAudit";
import { auditSummary, formatUtc } from "../src/lib/adminAudit";
import type { AdminStats, AuditLog } from "../src/lib/types";
import { createAdminWorker } from "./helpers/adminWorker";

const base = {
  id: "log", actor_user_id: "previous", target_user_id: null,
  action: "user.permissions.update", resource_type: "user_permissions", resource_id: null, created_at: "2026-01-01",
};

describe("safe shared audit presentation", () => {
  it("accepts malformed, empty and partially deleted events without implying an outcome", () => {
    for (const details of ["{", null, "[]", "true", '{"changes":[null,{},1]}']) {
      const event = auditSummary(serializeAdminAudit({ ...base, details }));
      expect(event.actor).toBe("Unavailable user");
      expect(event.result).toBe("Not recorded");
      expect(event.changes).toEqual([]);
    }
    expect(formatUtc("incomplete")).toBe("Unknown");
    expect(formatUtc("2026-04-01 12:34:56")).toBe("2026-04-01 12:34 UTC");
  });

  it("omits address-like legacy IDs and records an unavailable action without reporting success", () => {
    const event = serializeAdminAudit({ ...base, actor_user_id: "hidden@example.test", target_user_id: "hidden@example.test",
      resource_id: "hidden@example.test", action: "mail_admin_sync.run_requested", details: '{"result":"unavailable"}' });
    expect(JSON.stringify(event)).not.toContain("hidden");
    expect(auditSummary(event).result).toBe("Unavailable");
  });

  it("labels account and mailbox fields, keeps quota units and preserves the technical record", () => {
    const changes = [
      { field: "mailboxQuotaMb", before: 0, after: 2048 },
      { field: "role", before: "free", after: "pro" },
      { field: "systemRole", before: "user", after: "service_admin" },
      { field: "mailRole", before: "mailbox_user", after: "mailbox_admin" },
    ];
    const log = serializeAdminAudit({ ...base, details: JSON.stringify({ changes, mailboxQuotaMb: 1024 }) });
    const summary = auditSummary(log);
    expect(summary.changes).toEqual([
      { field: "Mailbox quota", before: "0 MB", after: "2048 MB" },
      { field: "Account role", before: "Free", after: "Pro" },
      { field: "System role", before: "User", after: "Service admin" },
      { field: "Mail role", before: "User", after: "Admin" },
    ]);
    expect(summary.snapshot).toEqual([{ label: "Mailbox quota", value: "1024 MB" }]);
    expect(log.details).toEqual({ changes, mailboxQuotaMb: 1024 });
  });

  it("keeps long recorded configurations separate from verified changes and omits nested unrelated data", () => {
    const permissions = Array.from({ length: 250 }, (_, i) => ({ key: "app:rule_" + i, effect: "allow", extra: "omit" }));
    const log = serializeAdminAudit({ ...base, details: JSON.stringify({ permissions, pages: [], secret: "omit", raw: { body: "omit" } }) });
    expect(JSON.stringify(log)).not.toContain("omit");
    expect(auditSummary(log)).toMatchObject({ hasSnapshot: true, changes: [], result: "Not recorded" });
    expect(auditSummary(log).snapshot).toHaveLength(250);
    expect(safeAuditDetails(JSON.stringify({ result: "success", changes: [
      { field: "systemRole", before: "user", after: "staff", extra: "omit" },
      { field: "role", before: "free", after: "free" },
      { field: "role", before: "user", after: "staff" },
      { field: "password", before: "omit", after: "omit" },
      { field: "page:dashboard", before: {}, after: "active" },
    ] }))).toEqual({ result: "success", changes: [{ field: "systemRole", before: "user", after: "staff" }] });
  });
});

describe("overview and audit on local Pages + D1", () => {
  it("counts the same users as the linked lists and searches the entire authorized history", async () => {
    const worker = await createAdminWorker();
    try {
      const { db } = worker;
      const date = new Date().toISOString();
      const day = date.slice(0, 10);
      for (const [id, role, status, global] of [
        ["owner", "owner", "active", "active"], ["admin", "admin", "active", "active"],
        ["member", "user", "active", "active"], ["old", "admin", "deleted", "active"],
        ["old-global", "admin", "active", "deleted"],
      ]) {
        await db.prepare(`INSERT INTO users (id,email,name,password_hash,system_role,status,global_status,created_at,updated_at)
          VALUES (?,?,?,'unused',?,?,?,?,?)`).bind(id, id + "@example.test", "Test " + id, role, status, global, date, date).run();
      }
      for (const [id, owner, status] of [
        ["a", "owner", "active"], ["b", "owner", "active"], ["c", "admin", "active"],
        ["d", "member", "deleted"], ["e", "old", "active"], ["f", "old-global", "active"],
      ]) {
        await db.prepare("INSERT INTO mail_accounts(id,user_id,mail_address,mail_status,created_at,updated_at) VALUES(?,?,?,?,?,?)")
          .bind(id, owner, id + "@example.test", status, date, date).run();
      }
      const events = Array.from({ length: 33 }, (_, index) => {
        const details = index === 1 ? "{" : index === 2 ? '{"changes":[null,1,"bad"]}' : index === 3
          ? JSON.stringify({ changes: [{ field: "role", before: "free", after: "pro" }], result: "success" })
          : index === 4 ? '{"changes":[{"field":"role"},{"field":"role","before":"free","after":"free"}]}'
          : index === 5 ? '{"changes":[{"field":"systemRole","before":"free","after":"pro"}]}'
          : index === 6 ? '{"changes":{"0":{"field":"role","before":"free","after":"pro"}}}'
          : index === 7 ? '{"changes":[]}'
          : '{"status":"active","secret":"omit-fixture"}';
        return db.prepare("INSERT INTO audit_logs(id,actor_user_id,target_user_id,action,details,created_at) VALUES (?,?,?,?,?,?)")
          .bind("audit-" + index, "owner", index === 4 ? "old" : "member", index === 5 ? "mail_account.update" : index === 7 ? "user.role.update" : "user.update", details, date);
      });
      await db.batch(events);
      await db.prepare("INSERT INTO admin_sync_logs(id,source,action,details,created_at) VALUES ('sync','mail_system_manual','manual_sync','{',?)")
        .bind(date).run();
      const admin = await worker.asUser("admin");
      const get = async <T>(path: string) => {
        const response = await admin("/api/admin/" + path);
        expect(response.status, path).toBe(200);
        expect(response.headers.get("cache-control")).toContain("no-store");
        return await response.json() as T;
      };
      const { stats } = await get<{ stats: AdminStats }>("stats");
      expect(stats).toMatchObject({ totalUsers: 3, activeUsers: 3, adminUsers: 1, superAdminUsers: 0, ownerUsers: 1,
        pendingDeletionUsers: 0, totalMailAccounts: 3, usersWithMailAccounts: 2, usersWithoutMailAccounts: 1,
        roleEvents: 1, canViewAudit: true, mailAdminSyncStatus: { lastSyncedAt: date, details: null } });
      expect(stats.recentAuditLogs).toHaveLength(10);
      expect(JSON.stringify(stats)).not.toContain("omit-fixture");
      const list = await get<{ total: number; users: { id: string }[] }>("users?mail=unassigned");
      expect(list.total).toBe(1);
      expect(list.users.map((user) => user.id)).toEqual(["member"]);
      expect((await get<{ total: number }>("users?mail=assigned")).total).toBe(2);
      expect((await get<{ total: number }>("mail/accounts")).total).toBe(3);
      type History = { total: number; events: AuditLog[] };
      const first = await get<History>("audit");
      const second = await get<History>("audit?page=2");
      expect(first.total).toBe(33);
      expect(first.events).toHaveLength(25);
      expect(new Set([...first.events, ...second.events].map((row) => row.id)).size).toBe(33);
      expect(JSON.stringify([first, second])).not.toContain("omit-fixture");
      const byDate = await get<History>("audit?from=" + day + "&until=" + day + "&q=Test%20member&event=mail_account.update");
      expect(byDate.total).toBe(1);
      expect(byDate.events[0].actorName).toBe("Test owner");
      expect((await get<History>("audit?event=roles&from=" + stats.roleEventsFrom)).total).toBe(stats.roleEvents);
      expect((await get<History>("audit?userId=member")).total).toBe(32);
      expect((await get<History>("audit?userId=old")).events[0].targetName).toBeNull();
      expect((await get<History>("audit?from=2099-01-01")).total).toBe(0);
      for (const query of ["page=0", "page=2.5", "from=2026-02-30", "from=2026-03-02&until=2026-03-01"]) {
        expect((await admin("/api/admin/audit?" + query)).status).toBe(400);
      }

      const member = await worker.asUser("member");
      expect((await member("/api/admin/audit")).status).toBe(403);
      await db.prepare("INSERT INTO user_permissions(id,user_id,permission_key,effect,granted_by,created_at) VALUES('view','member','admin:users:view','allow','owner',?)")
        .bind(date).run();
      expect((await member("/api/admin/audit")).status).toBe(403);
      expect(await (await member("/api/admin/stats")).json()).toMatchObject({ stats: { canViewAudit: false, roleEvents: null, recentAuditLogs: [] } });
      expect(await (await member("/api/admin/users/owner")).json()).toMatchObject({ canViewAudit: false, auditLogs: [] });
      // Definitions are global. Creating or relabelling them never assigns a grant.
      const path = "/api/admin/permissions";
      const definition = { key: "custom:sample:read", name: "Read sample reports", category: "custom", description: "Original" };
      expect(await (await member(path)).json()).toMatchObject({ canEdit: false });
      expect((await member(path, { method: "POST", body: definition })).status).toBe(403);
      expect((await admin(path, { method: "POST", body: { ...definition, key: "mail:example" } })).status).toBe(400);
      const created = await admin(path, { method: "POST", body: definition });
      expect(created.status).toBe(201);
      const { permission } = await created.json() as { permission: { id: string } };
      expect(permission).toMatchObject(definition);
      expect((await admin(path, { method: "POST", body: definition })).status).toBe(409);
      const editPath = path + "/" + permission.id;
      const patch = { method: "PATCH", body: { expectedDescription: "Original", description: "Revised" } };
      expect((await member(editPath, patch)).status).toBe(403);
      const edited = await admin(editPath, patch);
      expect(edited.status).toBe(200);
      expect(await edited.json()).toMatchObject({ permission: { ...definition, description: "Revised" } });
      expect((await admin(editPath, patch)).status).toBe(409);
      const definitions = await get<{ canEdit: boolean; permissions: { id: string; description: string }[] }>("permissions");
      expect(definitions.canEdit).toBe(true);
      expect(definitions.permissions.find((item) => item.id === permission.id)?.description).toBe("Revised");
      expect(await db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE resource_id=?").bind(permission.id).first("n")).toBe(2);
      expect(await db.prepare("SELECT COUNT(*) AS n FROM user_permissions WHERE permission_key=?").bind(definition.key).first("n")).toBe(0);
      await db.prepare("UPDATE users SET global_status='deletion_pending' WHERE id='member'").run();
      expect((await get<{stats: AdminStats}>("stats")).stats).toMatchObject({ pendingDeletionUsers: 1, activeUsers: 2 });
      expect((await get<{total: number}>("users?status=deletion_pending")).total).toBe(1);
    } finally {
      await worker.dispose();
    }
  }, 45000);
});
