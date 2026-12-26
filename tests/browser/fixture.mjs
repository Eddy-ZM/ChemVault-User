import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright-core";

export const origin = "http://127.0.0.1:4179";
const api = [
  ["user/external-identities", "identities"], ["auth/sso/mail/options", "mailOptions"],
  ["auth/me", "me"], ["user/usage", "usage"], ["user/services", "connected"],
  ["admin/stats", "stats"], ["admin/users", "users"], ["admin/users/[id]", "detail"],
  ["admin/users/[id]/permissions", "permissions"], ["admin/users/[id]/pages", "pages"],
  ["admin/users/[id]/services", "services"], ["admin/permissions", "definitions"],
  ["admin/permissions/[id]", "definition"], ["admin/audit", "audit"],
  ["admin/mail/accounts", "mail"], ["admin/mail/accounts/[id]", "mailbox"],
  ["admin/mail-sync/manual", "manual"], ["admin/lifecycle/[id]", "lifecycle"],
];
const mime = { ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".html": "text/html", ".json": "application/json" };

async function bundle(source, options = {}) {
  const result = await build({
    stdin: { contents: source, resolveDir: process.cwd(), loader: "ts" },
    bundle: true, platform: "node", format: "esm", write: false,
    ...options,
  });
  return import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));
}

async function seed(db, extraUsers) {
  const stamp = "2026-10-04T08:00:00.000Z";
  async function user(id, name, role = "user", status = "active", email = id + "@example.test") {
    const date = id.startsWith("entry-") ? "2026-01-01T00:00:00.000Z" : stamp;
    await db.prepare(`INSERT INTO users (id,email,password_hash,name,system_role,status,global_status,created_at,updated_at)
      VALUES (?,?,'unused',?,?,?,?,?,?)`).bind(id, email, name, role, status, status, date, date).run();
  }
  await user("operator", "Casey Admin", "owner");
  await user("alpha", "Avery Chen");
  await user("beta", "Blair Patel", "staff", "active", "long.address.for.user.directory.layout.testing@department.example.test");
  await user("former", "Removed Member", "user", "deleted");
  for (let i = 0; i < extraUsers; i++) {
    const code = String(i + 1).padStart(3, "0");
    await user("entry-" + code, "Member " + code, i === 2 ? "admin" : i === 3 ? "super_admin" : "user",
      i === 0 ? "deletion_pending" : i === 1 ? "disabled" : "active");
  }
  for (const [id, owner, status] of [["alpha", "alpha", "active"], ["ops", "operator", "active"], ["ops2", "operator", "active"], ["archived", "beta", "deleted"], ["obsolete", "former", "active"]]) {
    await db.prepare(`INSERT INTO mail_accounts (id,user_id,mail_address,mail_status,created_at,updated_at)
      VALUES (?,?,?,?,?,?)`).bind(id, owner, id + ".fixture@chemvault.science", status, stamp, stamp).run();
  }
  await db.prepare(`INSERT INTO external_identities (id,user_id,provider,provider_user_id,provider_email,metadata,created_at,updated_at)
    VALUES ('mail-binding','alpha','chemvault_mail','fixture-1','alpha.fixture@chemvault.science','{"source":"mail_password_binding"}',?,?)`).bind(stamp, stamp).run();

  const defs = (await db.prepare("SELECT key FROM permissions ORDER BY key").all()).results;
  const grants = defs.filter(({ key }) => key !== "codex.access" && !key.startsWith("service:") && !key.startsWith("mail:"));
  for (const { key } of grants) {
    const effect = key === "file:delete" || key.includes("admin:") || key.endsWith(":admin") ? "deny" : "allow";
    await db.prepare(`INSERT INTO user_permissions (id,user_id,permission_key,effect,granted_by,created_at)
      VALUES (?,'alpha',?,?,'operator',?)`).bind("rule-" + key, key, effect, stamp).run();
  }
  // D1 exec treats line breaks as statement boundaries.
  await db.batch([
    db.prepare(`INSERT INTO service_access (id,user_id,service_key,status,granted_by,created_at,updated_at)
      VALUES ('svc','alpha','chemvault_user','suspended','operator','2026','2026'),
             ('files','alpha','chemvault_file','active','operator','2026','2026')`),
    db.prepare(`INSERT INTO page_access (id,user_id,page_key,status,granted_by,created_at,updated_at)
      VALUES ('p1','alpha','dashboard','active','operator','2026','2026'),
             ('p2','alpha','security','disabled','operator','2026','2026')`),
  ]);
  for (let i = 0; i < 36; i++) {
    const action = i === 0 ? "user.permissions.update" : i === 1 ? "user.update" : "user.status.update";
    const details = i === 0 ? { permissions: grants.map(({ key }) => ({ key, effect: "allow" })), untrusted: "omit-fixture" }
      : i === 1 ? { changes: [{ field: "role", before: "free", after: "pro" }], result: "success" } : { status: "active" };
    await db.prepare(`INSERT INTO audit_logs (id,actor_user_id,target_user_id,action,resource_type,resource_id,details,created_at)
      VALUES (?,?,'alpha',?,'user','alpha',?,?)`).bind("evt-" + i, i === 2 ? null : "operator", action, JSON.stringify(details),
      new Date(Date.parse(stamp) - i * 60_000).toISOString()).run();
  }
}

async function backend(useWorker, handlers) {
  if (useWorker) {
    // Keep Miniflare native binaries relative to the installed package. The
    // in-memory module has a data: URL, so use an absolute import for Node.
    const { createAdminWorker } = await bundle('export { createAdminWorker } from "./tests/helpers/adminWorker.ts"', {
      alias: { miniflare: import.meta.resolve("miniflare") }, external: ["file://*"],
    });
    return createAdminWorker();
  }
  const { createAdminDatabase } = await bundle('export { createAdminDatabase } from "./tests/helpers/adminDatabase.ts"');
  const modules = handlers ?? await bundle([
    ...api.map(([path, name]) => 'export * as ' + name + ' from "./functions/api/' + path + '.ts";'),
    'export { createSession, getCookieName } from "./functions/_shared/auth.ts";',
  ].join("\n"));
  const db = createAdminDatabase();
  const env = { DB: db, JWT_SECRET: crypto.randomUUID(), LIFECYCLE_SERVICE_SECRET: crypto.randomUUID() };
  async function asUser(userId) {
    const session = userId && await modules.createSession({ env, request: new Request(origin), userId });
    return (endpoint, { method, body }) => {
      const url = new URL(endpoint, origin);
      const path = url.pathname;
      const item = api.find(([pattern]) => new RegExp("^/api/" + pattern.replace("[id]", "([^/]+)") + "$").test(path));
      const handler = modules[item?.[1]]?.["onRequest" + method[0] + method.slice(1).toLowerCase()];
      if (!handler) return Response.json({ error: { code: "NOT_FOUND", message: "Fixture endpoint unavailable." } }, { status: 404 });
      const id = item[0].includes("[id]") ? decodeURIComponent(path.split("/")[item[0].split("/").indexOf("[id]") + 2]) : undefined;
      const request = new Request(url, {
        method, body: JSON.stringify(body), headers: {
          "content-type": "application/json",
          ...(session ? { cookie: modules.getCookieName(env) + "=" + session.token } : {}),
        },
      });
      return handler({ env, request, params: { id } });
    };
  }
  return { db, asUser, dispose: () => db.close() };
}

// Both backends use synthetic data. ADMIN_TEST_WORKER=1 routes requests through
// the local Pages build and ephemeral Miniflare D1 instead of direct handlers.
export async function fixture({ extraUsers = 213, actor = "operator", dist = "dist", handlers, dev = false } = {}) {
  const useWorker = process.env.ADMIN_TEST_WORKER === "1";
  if (useWorker && (dev || handlers)) throw new Error("ADMIN_TEST_WORKER requires built assets and local Pages handlers");
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("External calls disabled by local browser fixture"); };
  let app, browser;
  async function close() {
    try {
      await browser?.close();
    } finally {
      try { await app?.dispose(); }
      finally { globalThis.fetch = nativeFetch; }
    }
  }
  try {
    app = await backend(useWorker, handlers);
    await seed(app.db, extraUsers);
    browser = await chromium.launch({
      headless: true,
      args: useWorker ? ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"] : [],
    });
    const client = await attachClient(browser, app, actor, resolve(dist), dev);
    return { ...client, db: app.db, close, version: browser.version() };
  } catch (error) {
    await close();
    throw error;
  }
}

async function attachClient(browser, app, actor, root, dev) {
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1699, height: 935 } });
  if (!dev) await context.routeWebSocket("**/*", socket => socket.close());
  const page = await context.newPage();
  const writes = [], errors = [], requests = [];
  let dispatch;
  async function signIn(userId) {
    dispatch = await app.asUser(userId);
  }
  await signIn(actor);
  page.setDefaultTimeout(6000);
  page.on("pageerror", error => errors.push(error.message));
  const options = { intercept: null };
  await context.route("**/*", async route => {
    const incoming = route.request();
    const url = new URL(incoming.url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort();
    try {
      if (!path.startsWith("/api/")) {
        if (dev) return route.continue();
        const file = resolve(root, extname(path) ? "." + path : "index.html");
        if (!file.startsWith(root + sep) || !mime[extname(file)]) return route.abort();
        return await route.fulfill({ contentType: mime[extname(file)], body: await readFile(file) });
      }
      const method = incoming.method();
      const body = incoming.postData();
      requests.push({ path, method, search: url.search });
      const payload = body ? JSON.parse(body) : undefined;
      if (method !== "GET") writes.push({ path, method, body: payload });
      if (options.intercept && await options.intercept({ route, method, url, path, body })) return;
      const result = await dispatch(path + url.search, { method, body: payload });
      return await route.fulfill({ status: result.status, contentType: "application/json", body: await result.text() });
    } catch (e) {
      if (!page.isClosed() && !/has been closed|aborted|cancelled|disposed/i.test(e.message)) errors.push(path + " " + e.message.slice(0, 160));
      await route.abort().catch(() => {});
    }
  });
  return { page, errors, requests, writes, options, signIn };
}
