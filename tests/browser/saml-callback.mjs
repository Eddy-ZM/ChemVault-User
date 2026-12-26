import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const { outputFiles } = await build({
  entryPoints: ["functions/_shared/samlPages.ts"], bundle: true, platform: "node", format: "esm", write: false,
  banner: { js: 'import {createRequire} from "node:module"; const require = createRequire(process.cwd() + "/package.json");' },
});
const { postToOpenAI } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const origin = "https://user.chemvault.science";
const start = origin + "/saml/openai/continue?flow=synthetic-only";
const acsUrl = "https://auth.openai.com/api/accounts/oaisamlv1/oaisaml_test/acs";
const callback = "https://chatgpt.com/api/auth/callback/openai";
const browser = await chromium.launch({
  headless: true, args: ["--disable-background-networking", "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND"],
});

async function check(status, relay, target = callback, viaResume = false) {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  const response = postToOpenAI({ acsUrl }, "<synthetic/>", relay);
  const html = await response.text();
  const posts = [], redirects = [];
  const resume = "https://auth.openai.com/synthetic-resume";
  // Fetch interception includes redirect hops that Playwright's page.route skips.
  const client = await page.context().newCDPSession(page);
  await client.send("Fetch.enable");
  client.on("Fetch.requestPaused", ({ requestId, request }) => {
    const reply = (responseCode, headers, body = "") => client.send("Fetch.fulfillRequest", {
      requestId, responseCode, body: Buffer.from(body).toString("base64"),
      responseHeaders: [...headers].map(([name, value]) => ({ name, value })),
    });
    if (request.url === start) return reply(200, response.headers, html);
    if (request.url === acsUrl) {
      posts.push(request);
      return reply(status, [["Location", viaResume ? resume : target]]);
    }
    if (request.url === resume && viaResume) {
      redirects.push(request.method);
      return reply(302, [["Location", target]]);
    }
    if (request.url === target) {
      redirects.push(request.method);
      return reply(200, [["Content-Type", "text/html"]], "<title>Done</title>");
    }
    return reply(404, []);
  });
  await page.addInitScript(() => {
    addEventListener("securitypolicyviolation", e => { window.blocked = e.effectiveDirective; });
  });
  await page.goto(start, { waitUntil: "commit" });
  if (target === callback) {
    await page.waitForURL(callback);
    assert.deepEqual(redirects, viaResume ? ["GET", "GET"] : ["GET"]);
  } else {
    await page.waitForFunction(() => window.blocked === "form-action");
    assert.equal(page.url(), start);
    assert.deepEqual(redirects, []);
    assert.equal(await page.locator("form button:enabled").count(), 0);
    // A blocked redirect must not turn the original page into a replay button.
    const cancelled = await page.locator("form").evaluate(form => {
      let prevented = false;
      form.addEventListener("submit", e => { prevented = e.defaultPrevented; }, { once: true });
      form.requestSubmit();
      return prevented;
    });
    assert.equal(cancelled, true);
  }
  assert.equal(posts.length, 1);
  const [{ method, headers, postData }] = posts;
  assert.equal(method, "POST");
  assert.equal(new Headers(headers).get("origin"), origin);
  assert.equal(new Headers(headers).get("referer"), origin + "/");
  assert(!postData.includes("synthetic-only"), "flow leaked to ACS");
  const fields = new URLSearchParams(postData);
  assert.deepEqual(fields.getAll("RelayState"), relay === null ? [] : [relay]);
  assert.deepEqual(fields.getAll("SAMLResponse"), [Buffer.from("<synthetic/>").toString("base64")]);
  await page.close();
}

try {
  await check(302, null);
  await check(303, 'a+b/c=&"<>#%3F ?');
  await check(303, "消息%2B+中", callback, true);
  await check(302, "", "https://unrelated.invalid/redirect");
  await check(307, null, "https://unrelated.invalid/preserve-post");
  console.log("SAML callback passed in Chromium", browser.version());
} finally {
  await browser.close();
}
