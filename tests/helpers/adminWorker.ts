import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createSession, getCookieName } from "../../functions/_shared/auth";
import { createAdminDatabase } from "./adminDatabase";

async function initializeDatabase(db: D1Database) {
  const source = createAdminDatabase();
  try {
    // Preserve multiline SQL and triggers. Only seed the access catalogs.
    const schema = await source.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all<{ sql: string }>();
    await db.batch(schema.results.map(({ sql }) => db.prepare(sql)));
    for (const table of ["permissions", "role_permissions"]) {
      const { results } = await source.prepare(`SELECT * FROM ${table}`).all();
      if (!results.length) continue;
      const columns = Object.keys(results[0]);
      const sql = `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`;
      await db.batch(results.map((row) => db.prepare(sql).bind(...columns.map((name) => row[name]))));
    }
  } finally {
    source.close();
  }
}

/** Real local Pages router + ephemeral D1. No remote bindings or external requests. */
export async function createAdminWorker() {
  const root = resolve(tmpdir());
  const folder = mkdtempSync(join(root, "cv-admin-worker-"));
  let runtime: Miniflare | undefined;
  async function dispose() {
    try {
      await runtime?.dispose();
    } finally {
      if (dirname(resolve(folder)) === root && basename(folder).startsWith("cv-admin-worker-")) {
        rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  }

  try {
    const date = readFileSync("wrangler.toml", "utf8").match(/^compatibility_date = "([^"]+)"/m)?.[1];
    if (!date) throw new Error("Missing Pages compatibility date");
    const out = join(folder, "bundle");
    // The build CLI runs before Miniflare's outboundService can protect it.
    const offline = join(folder, "offline.cjs");
    writeFileSync(offline, `
      const deny = () => { throw new Error("No network during the local Pages build"); };
      globalThis.fetch = deny;
      require("node:net").Socket.prototype.connect = deny;
    `);
    // Build outside the project so Wrangler cannot discover developer vars,
    // local D1 state or account credentials. Inherit only OS executable paths.
    execFileSync(process.execPath, [
      "--require", offline, resolve("node_modules/wrangler/bin/wrangler.js"), "pages", "functions", "build", resolve("functions"),
      "--project-directory", folder, "--outdir", out, "--compatibility-date", date, "--compatibility-flags", "nodejs_compat",
    ], {
      cwd: folder, windowsHide: true, timeout: 30_000,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        PATHEXT: process.env.PATHEXT, COMSPEC: process.env.COMSPEC, TEMP: folder, TMP: folder, TMPDIR: folder,
        HOME: folder, USERPROFILE: folder, APPDATA: folder, LOCALAPPDATA: folder, XDG_CONFIG_HOME: folder,
        WRANGLER_LOG_PATH: folder, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", CI: "true",
      },
    });
    // No lifecycle URLs: deletion exercises the recoverable pending state.
    const bindings = { JWT_SECRET: crypto.randomUUID(), LIFECYCLE_SERVICE_SECRET: crypto.randomUUID() };
    const worker = new Miniflare(convertV4MiniflareOptions({
      // The normal non-Vitest default can fetch Request.cf metadata online.
      cf: false, rootPath: folder, resourceTmpPath: folder,
      host: "127.0.0.1", port: 0, modules: true, scriptPath: join(out, "index.js"),
      compatibilityDate: date, compatibilityFlags: ["nodejs_compat"], bindings, d1Databases: ["DB"],
      outboundService: () => { throw new Error("Unexpected external request"); },
    }));
    runtime = worker;
    const db = await worker.getD1Database("DB") as unknown as D1Database;
    await initializeDatabase(db);
    const origin = "http://127.0.0.1:8788";
    async function asUser(userId?: string | null) {
      const env = { DB: db, ...bindings };
      const session = userId && await createSession({ env, request: new Request(origin), userId });
      return (path: string, { method = "GET", body }: { method?: string; body?: unknown } = {}) => {
        if (!path.startsWith("/api/")) throw new Error("Expected a local API path");
        return worker.dispatchFetch(origin + path, {
          method, redirect: "manual",
          headers: {
            "content-type": "application/json",
            ...(session ? { cookie: getCookieName(env) + "=" + session.token } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      };
    }
    return { db, asUser, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
