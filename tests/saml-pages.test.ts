import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { SAML, ValidateInResponseTo } from "@node-saml/node-saml";
import { DatabaseSync } from "node:sqlite";
import { deflateRawSync } from "node:zlib";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../functions/_shared/security";
import { samlConfig, samlUrls } from "../functions/_shared/samlConfig";
import { postToOpenAI } from "../functions/_shared/samlPages";
import type { Env } from "../functions/_shared/types";
import { credentials } from "./helpers/samlTestKeys";
import { sanitizeReturnTo } from "../functions/_shared/returnTo";

const origin = "https://user.chemvault.science";
const acs = "https://example.test/openai/acs";
const issuer = "urn:example:workspace";
const relay = 'preserve&"<value>';
const login = "member@example.org";
const mail = "member@chemvault.science";
const password = crypto.randomUUID();
const folder = mkdtempSync(join(tmpdir(), "cv-saml-"));
let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let env: Env;
let options: (overrides?: Record<string, string>) => ReturnType<typeof convertV4MiniflareOptions>;

function requestForm(id: string, method: string) {
  const xml = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="${id}" Version="2.0"
    IssueInstant="${new Date().toISOString()}" AssertionConsumerServiceURL="${acs}" Destination="${samlUrls.ssoUrl}">
    <saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${issuer}</saml:Issuer>
  </samlp:AuthnRequest>`;
  const data = (method === "GET" ? deflateRawSync(xml) : Buffer.from(xml)).toString("base64");
  return new URLSearchParams({ SAMLRequest: data, RelayState: relay });
}

function authRequest(id: string, method = "GET") {
  const form = requestForm(id, method).toString();
  return method === "GET"
    ? mf.dispatchFetch(samlUrls.ssoUrl + "?" + form, { redirect: "manual" })
    : mf.dispatchFetch(samlUrls.ssoUrl, { redirect: "manual", method, body: form,
      headers: { "content-type": "application/x-www-form-urlencoded" } });
}

async function begin(id: string, method = "GET", signedUrl?: string) {
  const initial = signedUrl
    ? await mf.dispatchFetch(signedUrl, { redirect: "manual" })
    : await authRequest(id, method);
  expect(initial.status).toBe(303);
  const url = initial.headers.get("location")!;
  expect(url).toMatch(/^https:\/\/user\.chemvault\.science\/saml\/openai\/continue\?flow=[\w-]{22}$/);
  const cookie = initial.headers.get("set-cookie")!;
  expect(cookie).toMatch(/^__Host-.*; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
  return { url, cookie: cookie.split(";")[0] };
}

async function signIn() {
  const response = await mf.dispatchFetch(origin + "/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: login, password }),
  });
  expect(response.status).toBe(200);
  return response.headers.get("set-cookie")!.split(";")[0];
}

async function confirmPage(id: string, method = "GET", signedUrl?: string) {
  const { url, cookie } = await begin(id, method, signedUrl);
  const denied = await mf.dispatchFetch(url, { redirect: "manual" });
  expect(denied.status).toBe(400);
  const unauth = await mf.dispatchFetch(url, { headers: { cookie }, redirect: "manual" });
  expect(unauth.status).toBe(303);
  const location = new URL(unauth.headers.get("location")!);
  expect(location.origin + location.pathname).toBe(origin + "/login");
  expect(sanitizeReturnTo(location.searchParams.get("returnTo"))).toBe(url);
  const session = await signIn();
  const headers = { cookie: cookie + "; " + session, origin, "content-type": "application/x-www-form-urlencoded" };
  const page = await mf.dispatchFetch(url, { headers, redirect: "manual" });
  expect(page.status).toBe(200);
  expect(page.headers.get("access-control-allow-origin")).toBeNull();
  expect(page.headers.get("referrer-policy")).toBe("same-origin");
  expect(page.headers.get("content-security-policy")).toContain("form-action " + origin + ";");
  const html = await page.text();
  expect(html).toContain(mail);
  expect(html).not.toContain("SAMLResponse");
  const token = html.match(/name="confirm" value="([a-f0-9]{64})"/)![1];
  const post = (overrides = {}, value = token) => mf.dispatchFetch(url, {
    method: "POST", headers: { ...headers, ...overrides }, redirect: "manual", body: "confirm=" + value,
  });
  return { post, cookie };
}

// Compile and execute the real Pages router in workerd. No Cloudflare account,
// existing .dev.vars, production D1 data or network access is needed.
beforeAll(async () => {
  const config = readFileSync("wrangler.toml", "utf8");
  const date = config.match(/^compatibility_date = "([^"]+)"/m)![1];
  expect(config).toContain('compatibility_flags = ["nodejs_compat"]');
  execFileSync(process.execPath, [
    resolve("node_modules/wrangler/bin/wrangler.js"), "pages", "functions", "build",
    "--outdir", folder, "--compatibility-date", date, "--compatibility-flags", "nodejs_compat",
  ], { env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" } });
  const keys = await credentials();
  const bindings = {
    SAML_OPENAI_ENABLED: "true", SAML_OPENAI_ACS_URL: acs, SAML_OPENAI_SP_ENTITY_ID: issuer,
    SAML_IDP_PRIVATE_KEY: keys.privateKey, SAML_IDP_CERTIFICATE: keys.certificate, JWT_SECRET: crypto.randomUUID(),
  };
  options = (overrides = {}) => convertV4MiniflareOptions({
    cf: false, host: "127.0.0.1", port: 0,
    // Resolve the temporary bundle relative to its own directory on Linux and Windows.
    modules: true, modulesRoot: folder, scriptPath: join(folder, "index.js"),
    compatibilityDate: date, compatibilityFlags: ["nodejs_compat"],
    bindings: { ...bindings, ...overrides }, d1Databases: ["DB"], outboundService: () => { throw new Error("Unexpected external request"); },
  });
  mf = new Miniflare(options());
  db = await mf.getD1Database("DB");
  env = { ...bindings, DB: db as unknown as D1Database };

  // Keep multi-line statements (including triggers) intact for D1.
  const schema = new DatabaseSync(":memory:");
  try {
    for (const path of ["schema.sql", "migrations/002_permissions_mail_system.sql",
      "migrations/003_external_identities_sso.sql", "migrations/015_openai_saml.sql"]) {
      schema.exec(readFileSync("db/" + path, "utf8"));
    }
    const statements = schema.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all();
    await db.batch(statements.map(row => db.prepare(String(row.sql))));
  } finally {
    schema.close();
  }
  await db.batch([
    db.prepare(`INSERT INTO users(id,email,password_hash,name,created_at,updated_at) VALUES('u',?,?,'Member','2026','2026')`)
      .bind(login, await hashPassword(password)),
    db.prepare(`INSERT INTO mail_accounts(id,user_id,mail_address,created_at,updated_at) VALUES('m','u',?,'2026','2026')`).bind(mail),
    db.prepare(`INSERT INTO external_identities(id,user_id,provider,provider_user_id,provider_email,metadata,created_at,updated_at)
      VALUES('e','u','chemvault_mail','native-id',?,'{"source":"mail_password_binding"}','2026','2026')`).bind(mail),
    db.prepare(`INSERT INTO user_permissions(id,user_id,permission_key,effect,created_at) VALUES('p','u','codex.access','allow','2026')`),
  ]);
}, 45_000);

afterAll(async () => {
  await mf?.dispose();
  if (dirname(resolve(folder)) === resolve(tmpdir()) && folder.startsWith(join(tmpdir(), "cv-saml-"))) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("OpenAI SAML Pages worker", () => {
  it("publishes public metadata only on the canonical origin", async () => {
    const response = await mf.dispatchFetch(samlUrls.idpEntityId);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/samlmetadata\+xml/);
    expect(await response.text()).toContain(samlUrls.ssoUrl);
    expect((await mf.dispatchFetch("https://preview.example.test/saml/openai/metadata")).status).toBe(404);
  });

  it("fails closed for missing, disabled, invalid and mismatched configuration", async () => {
    expect(samlConfig(env).acsUrl).toBe(acs);
    for (const change of [
      { SAML_OPENAI_ENABLED: "false" }, { SAML_OPENAI_ACS_URL: "http://example.test/acs" },
      { SAML_OPENAI_ACS_URL: "https://id@example.test/acs" }, { SAML_OPENAI_SP_ENTITY_ID: "" },
      { SAML_IDP_CERTIFICATE: (await credentials(Date.now() - 7200_000)).certificate },
      { SAML_IDP_PRIVATE_KEY: (await credentials()).privateKey },
    ]) expect(() => samlConfig({ ...env, ...change })).toThrow("unavailable");
  });

  it("allows the ChatGPT redirect only for OpenAI and keeps the form pointed at the configured ACS", async () => {
    const acsUrl = "https://auth.openai.com/api/accounts/oaisamlv1/oaisaml_test/acs";
    const config = samlConfig(env);
    const page = postToOpenAI({ ...config, acsUrl }, "<test/>", null);
    expect(page.headers.get("referrer-policy")).toBe("strict-origin");
    expect(page.headers.get("content-security-policy")).toContain("form-action https://auth.openai.com https://chatgpt.com;");
    expect(await page.text()).toContain(`action="${acsUrl}"`);
    const other = postToOpenAI(config, "<test/>", "https://untrusted.test");
    expect(other.headers.get("content-security-policy")).toContain("form-action https://example.test;");
    expect(other.headers.get("content-security-policy")).not.toContain("chatgpt.com");
  });

  it.each([null, "", "+/=%2B %20#@", "中文+?=🙂"])("round trips RelayState %j via D1 and the ACS form", async state => {
    const id = "_" + crypto.randomUUID();
    const fields = requestForm(id, "GET");
    if (state === null) fields.delete("RelayState");
    else fields.set("RelayState", state);
    const { post } = await confirmPage(id, "GET", samlUrls.ssoUrl + "?" + fields);
    const before = await db.prepare("SELECT relay_state FROM saml_requests WHERE request_id=?").bind(id).first();
    expect(before).toEqual({ relay_state: state });
    const response = await post();
    expect(response.status).toBe(200);
    const html = await response.text();
    const echoed = [...html.matchAll(/name="RelayState" value="([^"]*)"/g)].map(match => match[1]);
    expect(echoed).toEqual(state === null ? [] : [state]);
    const xml = Buffer.from(html.match(/name="SAMLResponse" value="([^"]+)"/)![1], "base64").toString();
    expect(xml.match(/InResponseTo="[^"]+"/g)).toEqual(Array(2).fill(`InResponseTo="${id}"`));
    expect((await post()).status).toBe(410);
  });

  it.each(["GET", "POST"])("handles %s requests, authenticates and issues exactly once", async method => {
    const id = "_flow" + method;
    const { post, cookie } = await confirmPage(id, method);
    expect((await authRequest(id, method)).status).toBe(409);
    expect((await post({ origin: "https://untrusted.test" })).status).toBe(403);
    expect((await post({}, "0".repeat(64))).status).toBe(403);
    expect((await post({ cookie: cookie + "; " + await signIn() })).status).toBe(403);
    const responses = await Promise.all([post(), post()]);
    expect(responses.filter(r => r.status === 200)).toHaveLength(1);
    expect([409, 410]).toContain(responses.find(r => r.status !== 200)?.status);
    const ok = responses.find(r => r.status === 200)!;
    expect(ok.headers.get("cache-control")).toContain("no-store");
    expect(ok.headers.get("content-security-policy")).toContain("form-action https://example.test");
    expect(ok.headers.get("set-cookie")).toContain("Max-Age=0");
    const html = await ok.text();
    expect(html).toContain(`action="${acs}"`);
    expect(html).toContain("preserve&amp;&quot;&lt;value&gt;");
    const xml = Buffer.from(html.match(/name="SAMLResponse" value="([^"]+)"/)![1], "base64").toString();
    expect(xml).toContain(`InResponseTo="${id}"`);
    expect(xml).toContain(mail);
    expect(xml).not.toContain(login);
    expect(xml.match(/<ds:Signature /g)).toHaveLength(2);
    expect((await post()).status).toBe(410);
    expect((await authRequest(id, method)).status).toBe(409);
    expect(await db.prepare("SELECT relay_state FROM saml_requests WHERE request_id=?").bind(id).first()).toEqual({ relay_state: null });
  });

  it("rechecks the grant and expiry after the confirmation page was opened", async () => {
    const { post } = await confirmPage("_revoke");
    await db.prepare("UPDATE user_permissions SET effect='deny' WHERE id='p'").run();
    expect((await post()).status).toBe(403);
    await db.prepare("UPDATE saml_requests SET expires_at=0 WHERE request_id='_revoke'").run();
    expect((await post()).status).toBe(410);
    await db.prepare("UPDATE user_permissions SET effect='allow' WHERE id='p'").run();
    const audit = await db.prepare("SELECT action, details FROM audit_logs WHERE resource_type='openai_saml'").all();
    expect(audit.results.some(row => row.action === "saml.openai.denied")).toBe(true);
    expect(JSON.stringify(audit.results)).not.toContain(mail);
  });

  it("accepts a signed redirect from a SAML SP and returns a verifiable sign-in", async () => {
    const keyPair = await credentials();
    const sp = new SAML({
      callbackUrl: acs, issuer, audience: issuer, entryPoint: samlUrls.ssoUrl,
      idpCert: env.SAML_IDP_CERTIFICATE!, idpIssuer: samlUrls.idpEntityId,
      signatureAlgorithm: "sha256", privateKey: keyPair.privateKey, disableRequestedAuthnContext: true,
      wantAssertionsSigned: true, wantAuthnResponseSigned: true, validateInResponseTo: ValidateInResponseTo.always,
    });
    try {
      await mf.setOptions(options({ SAML_OPENAI_ENABLED: "false" }));
      expect((await mf.dispatchFetch(samlUrls.idpEntityId)).status).toBe(404);
      await mf.setOptions(options({ SAML_OPENAI_SP_CERTIFICATE: keyPair.certificate }));
      const doc = await (await mf.dispatchFetch(samlUrls.idpEntityId)).text();
      expect(doc).toContain('WantAuthnRequestsSigned="true"');
      expect(doc).not.toContain("HTTP-POST");
      expect((await authRequest("_unsigned")).status).toBe(400);
      const url = await sp.getAuthorizeUrlAsync(relay, {});
      const { post } = await confirmPage("_signed", "GET", url);
      const response = await post();
      expect(response.status).toBe(200);
      const html = await response.text();
      const SAMLResponse = html.match(/name="SAMLResponse" value="([^"]+)"/)![1];
      const { profile } = await sp.validatePostResponseAsync({ SAMLResponse });
      expect(profile).toMatchObject({ nameID: mail, email: mail, issuer: samlUrls.idpEntityId });
    } finally {
      await mf.setOptions(options());
    }
  }, 20_000);
});
