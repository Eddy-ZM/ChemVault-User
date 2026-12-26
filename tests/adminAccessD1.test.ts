import { qtmPermission } from "../functions/_shared/accessPolicy";
import { expect, it } from "vitest";
import { codexAccessPermission } from "../functions/_shared/permissionCatalog";
import type { AccessSnapshot } from "../src/lib/adminAccess";
import { createAdminWorker } from "./helpers/adminWorker";

it("runs the three access editors, competing saves and permission checks through real Pages and local D1", async () => {
  const worker = await createAdminWorker();
  try {
    const { db } = worker;
    const mailbox = "fixture-access@chemvault.science";
    await db.prepare(`INSERT INTO users (id,email,password_hash,name,system_role,created_at,updated_at) VALUES
      ('operator','operator@example.test','','Operator','admin','2026','2026'),
      ('target','target@example.test','','Member','user','2026','2026')`).run();
    await db.prepare(`INSERT INTO mail_accounts (id,user_id,mail_address,created_at,updated_at)
      VALUES ('mail','target',?,'2026','2026')`).bind(mailbox).run();
    await db.prepare(`INSERT INTO external_identities (id,user_id,provider,provider_user_id,provider_email,metadata,created_at,updated_at)
      VALUES ('ext','target','chemvault_mail','fixture-id',?,'{"source":"mail_password_binding"}','2026','2026')`).bind(mailbox).run();

    const api = await worker.asUser("operator");
    const member = await worker.asUser("target");
    const base = "/api/admin/users/target/";
    const read = async () => {
      const response = await api(base + "permissions");
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      return await response.json() as AccessSnapshot;
    };
    expect((await member(base + "permissions")).status).toBe(403);
    const initial = await read();
    const permissions = initial.definitions
      .filter(({ key }) => key !== codexAccessPermission && key !== qtmPermission)
      .map(({ key }) => ({ key, effect: key === "page:dashboard:view" ? "allow" : "deny" }));
    const pages = initial.pageGroups.map(({ key }) => ({ pageKey: key, status: key === "dashboard" ? "active" : "disabled" }));
    const body = { mode: "delta", expectedRevision: initial.revisions.permissions, permissions, pages };
    const save = () => api(base + "permissions", { method: "PATCH", body });
    const saved = await Promise.all([save(), save()]);
    expect(saved.map(({ status }) => status).sort()).toEqual([200, 409]);
    const count = (table: string) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>("n");
    expect(await count("user_permissions")).toBe(permissions.length);
    expect(await count("page_access")).toBe(pages.length);
    expect(await count("audit_logs")).toBe(1);
    expect(await db.prepare("SELECT id FROM user_permissions WHERE permission_key=?").bind(codexAccessPermission).first()).toBeNull();

    const after = await read();
    expect((await api(base + "pages", { method: "PATCH", body: {
      mode: "delta", expectedRevision: after.revisions.pages, pages: [{ pageKey: "profile", status: "inherit" }],
    } })).status).toBe(200);
    const changeService = (data: AccessSnapshot) => api(base + "services", { method: "PATCH", body: {
      mode: "delta", expectedRevision: data.revisions.services, services: [{ serviceKey: "chemvault_user", status: "disabled" }],
    } });
    expect((await changeService(after)).status).toBe(409);
    expect((await changeService(await read())).status).toBe(200);
    const check = "/api/access/check?permission=page:dashboard:view";
    expect(await (await member(check)).json()).toMatchObject({ allowed: true });
    expect(await (await member(check + "&page=dashboard&service=chemvault_user")).json())
      .toMatchObject({ allowed: false, reason: "service_disabled" });

    expect(await db.prepare("SELECT id FROM user_permissions WHERE permission_key=?").bind(qtmPermission).first()).toBeNull();

    // An administrator cannot enable a personal workspace for any other member.
    expect((await api(base + "permissions", { method: "PATCH", body: {
      mode: "delta", expectedRevision: initial.revisions.qtm, qtmOnly: true, userId: "target",
      permissions: [{ key: qtmPermission, effect: "allow" }], pages: [],
    } })).status).toBe(403);
    expect(await count("user_permissions")).toBe(permissions.length);
    expect(await count("page_access")).toBe(pages.length - 1);
    expect(await count("audit_logs")).toBe(3);

    // The original sign-in review remains current despite unrelated saves.
    expect((await api(base + "permissions", { method: "PATCH", body: {
      mode: "delta", expectedRevision: initial.revisions.saml, samlOnly: true, expectedSamlMailbox: mailbox,
      permissions: [{ key: codexAccessPermission, effect: "allow" }], pages: [],
    } })).status).toBe(200);
    expect(await count("user_permissions")).toBe(permissions.length + 1);
    expect(await count("page_access")).toBe(pages.length - 1);
    expect(await count("audit_logs")).toBe(4);
  } finally {
    await worker.dispose();
  }
}, 45_000);
