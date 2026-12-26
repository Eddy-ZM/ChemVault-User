import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fixture, origin } from "./fixture.mjs";

const shots = process.argv[3];
if (shots) await mkdir(shots, { recursive: true });
const f = await fixture({ dist: process.argv[2] || "dist", dev: process.env.ADMIN_TEST_DEV === "1" });
const { db, page, writes, errors, options } = f;
const root = "/admin/users/";
const main = page.locator("main");
const dialog = page.getByRole("dialog");
const button = (name, parent = main) => parent.getByRole("button", { name, exact: true });
const group = (key) => page.locator('[data-permission-page="' + key + '"]');
const status = (name) => main.getByRole("combobox", { name: name + " direct status", exact: true });
const action = (key) => main.getByRole("combobox", { name: key + " direct rule", exact: true });
const account = (key) => main.locator('[data-managed-user="' + key + '"]');
const tab = (name) => main.locator(".managed-tabs").getByRole("link", { name, exact: true });
const search = main.getByRole("searchbox");
const sso = main.getByRole("switch", { name: "Allow OpenAI Codex SSO" });
const savebar = main.locator(".save-bar");
const suppressed = () => savebar.waitFor({ state: "hidden" });
const review = async () => {
  await button("Review changes").click();
  await dialog.getByRole("heading", { name: /^Review / }).waitFor();
};
const commit = async (count = 1) => {
  const before = writes.length;
  const save = button("Save " + count + (count === 1 ? " change" : " changes"), dialog);
  await save.click();
  await dialog.waitFor({ state: "hidden" });
  await suppressed();
  assert.equal(writes.length, before + 1);
};
const go = async (url) => {
  await page.goto(origin + url);
  await account(url.split("/")[3]).waitFor();
};
const snapshot = async (name) => { if (shots) await page.screenshot({ path: join(shots, name + ".png") }); };
const sql = async (text, ...values) => (await db.prepare(text).bind(...values).all()).results.map((r) => ({...r}));
const readState = async () => ({
  permissions: await sql("SELECT permission_key,effect FROM user_permissions WHERE user_id='alpha' ORDER BY permission_key"),
  services: await sql("SELECT service_key,status FROM service_access WHERE user_id='alpha' ORDER BY service_key"),
  pages: await sql("SELECT page_key,status FROM page_access WHERE user_id='alpha' ORDER BY page_key"),
});
const visibleRows = main.locator("[data-permission-page]");
const title = async (label) => assert.equal(await main.locator("h1").innerText(), label);
const noOverflow = async (label) => {
  const extra = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth,
    ...Array.from(document.querySelectorAll(".modal-content,.modal-panel,.managed-header"), (el) => el.scrollWidth - el.clientWidth)));
  assert.equal(extra, 0, label);
};
const errorResponse = (status) => async ({ route, method }) => {
  if (method !== "PATCH") return;
  await route.fulfill({ status, json: { error: { code: "TEST", message: "Synthetic error " + status } } });
  return true;
};

async function verifyIdentity() {
  await page.goto(origin + "/admin/users");
  const user = (name) => main.getByRole("link", { name, exact: true });
  await user("Avery Chen").waitFor();
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  options.intercept = async ({ path, route }) => {
    if (path !== rootApi("alpha", "permissions")) return;
    started();
    await wait;
    await route.fulfill({ json: { userId: "alpha" } }).catch(() => {});
    return true;
  };
  await user("Avery Chen").click();
  await Promise.race([startedPromise, page.waitForTimeout(2500).then(() => { throw new Error("Slow request was never made"); })]);
  assert.equal(await savebar.count(), 0);
  assert.equal(await main.locator("[data-managed-user]").count(), 0);
  await main.getByRole("link", { name: "Back to users" }).click();
  await user("Blair Patel").click();
  await account("beta").waitFor();
  release();
  await page.waitForTimeout(100);
  await title("Blair Patel");
  assert.equal(await page.locator('[aria-label="Account menu for Casey Admin"]').count(), 1);
  options.intercept = async ({ path, route }) => {
    if (path !== rootApi("beta", "permissions")) return;
    await route.fulfill({ json: { userId: "alpha" } });
    return true;
  };
  await page.goto(origin + root + "beta/permissions");
  await main.getByText("Account unavailable").waitFor();
  assert.match(await main.innerText(), /could not be matched/);
  assert.equal(await savebar.count() + await main.locator("[data-managed-user]").count(), 0);
  options.intercept = async ({ path, route }) => {
    if (!path.endsWith("/users/beta")) return;
    // Same ID, but a stale identity response from an earlier revision.
    await route.fulfill({ json: { user: { id: "beta", name: "Previous Name", email: "stale@example.test",
      role: "free", systemRole: "staff", status: "active", globalStatus: "active", updatedAt: "2026-01-01" } } });
    return true;
  };
  const check = page.waitForResponse((response) => response.url().endsWith("/users/beta"));
  await button("Try again").click();
  await check;
  await main.getByText(/could not be matched/).waitFor();
  assert.equal(await main.getByText("Previous Name").count() + await savebar.count() + await sso.count(), 0);
  for (const code of [403, 404]) {
    options.intercept = async ({ path, route }) => {
      if (!path.endsWith("/users/beta")) return;
      await route.fulfill({ status: code, json: { error: { code: "TEST", message: "Unavailable" } } });
      return true;
    };
    await button("Try again").click();
    await main.getByText(code === 403 ? "You cannot view this account." : "This account could not be found.").waitFor();
    assert.equal(await main.getByRole("switch").count(), 0);
  }
  options.intercept = null;
  await button("Try again").click();
  await account("beta").waitFor();
  await title("Blair Patel");
  assert.equal(await sso.isDisabled(), true);
  assert.equal(writes.length, 0);
}

function rootApi(user, section) { return "/api" + root + user + "/" + section; }

async function verifyStatusAndScope() {
  await go(root + "alpha");
  const dashboard = main.locator('[data-access-key="dashboard"]');
  assert.match(await dashboard.innerText(), /Blocked by service/);
  assert.match(await dashboard.innerText(), /User Center · suspended/);
  assert.match(await dashboard.innerText(), /Local entry with sign-in/);
  await dashboard.getByRole("link", { name: /User Center/ }).click();
  assert.equal(await status("User Center").inputValue(), "suspended");
  assert.equal(await main.locator("[data-access-key]").count(), 1);
  await button("Clear filters").click();
  assert.equal(await status("Docs").inputValue(), "inherit");
  await search.fill("chemvault_user");
  await main.getByLabel("Bulk status for visible services").selectOption("active");
  await button("Apply to 1 shown").click();
  await review();
  assert.equal(writes.length, 0);
  assert.match(await dialog.innerText(), /suspended/i);
  assert.match(await dialog.innerText(), /Dashboard/);
  const outcomes = dialog.locator("details.review-detail").first();
  await outcomes.locator("summary").click();
  assert.match(await outcomes.innerText(), /Blocked by service.*Allowed/);
  await button("Cancel", dialog).click();
  await page.waitForFunction(() => document.activeElement?.innerText === "Review changes");
  await tab("Pages").click();
  await button("Stay on page", dialog).click();
  assert.equal(await status("User Center").inputValue(), "active");
  await page.goBack();
  await button("Stay on page", dialog).click();
  assert.equal(await status("User Center").inputValue(), "active");
  await button("Reset").click();
  assert.equal(await status("User Center").inputValue(), "suspended");
  assert.equal(writes.length, 0);
  const before = await readState();
  await status("User Center").selectOption("active");
  await review();
  await commit();
  const body = writes.at(-1).body;
  assert.equal(body.mode, "delta");
  assert.equal(body.userId, "alpha");
  assert.deepEqual(body.services, [{ serviceKey: "chemvault_user", status: "active" }]);
  const after = await readState();
  assert.deepEqual(after.pages, before.pages);
  assert.deepEqual(after.permissions, before.permissions);
  assert.deepEqual(after.services, before.services.map((item) => item.service_key === "chemvault_user" ? { ...item, status: "active" } : item));
  await tab("Pages").click();
  await status("Dashboard").waitFor();
  assert.equal(await status("Dashboard").inputValue(), "active");
  assert.match(await dashboard.innerText(), /Allowed/);
  await search.fill("Dashboard");
  await status("Dashboard").selectOption("inherit");
  await review();
  await commit();
  assert.deepEqual(writes.at(-1).body.pages, [{ pageKey: "dashboard", status: "inherit" }]);
  assert.deepEqual((await readState()).pages, [{ page_key: "security", status: "disabled" }]);
  await page.reload();
  await status("Dashboard").waitFor();
  assert.equal(await status("Dashboard").inputValue(), "inherit");
  assert.equal(await status("Security").inputValue(), "disabled");
  await status("Profile").selectOption("disabled");
  await tab("Overview").click();
  await button("Discard and leave", dialog).click();
  await main.getByRole("heading", { name: "Account overview" }).waitFor();
  await tab("Pages").click();
  assert.equal(await status("Profile").inputValue(), "inherit");
  assert.equal(writes.length, 2);
}

async function verifyPermissions() {
  await go(root + "alpha/permissions");
  const before = await readState();
  await search.fill("Blocked by service");
  assert.ok(await visibleRows.count() > 0);
  assert.equal(await group("dashboard").count(), 0);
  const entries = group("service_rules");
  assert.ok(await entries.locator("[data-action]").count() > 0);
  assert.equal(await entries.locator('[data-action="service:chemvault_file:access"]').count(), 0);
  assert.ok((await entries.locator("[data-action]").allInnerTexts()).every((text) => text.includes("Blocked by service")));
  await search.fill("");
  await main.getByRole("button", { name: /^Blocked / }).click();
  await entries.locator("[data-action]").first().waitFor();
  assert.equal(await entries.locator('[data-action="service:chemvault_file:access"]').count(), 0);
  await main.getByRole("button", { name: /^Allowed / }).click();
  await entries.locator('[data-action="service:chemvault_file:access"]').waitFor();
  assert.ok((await entries.locator("[data-action]").allInnerTexts()).every((text) => !text.includes("Blocked by service")));
  await button("Clear filters").click();
  await search.fill("unlikely-missing-service-fixture");
  await button("Show all groups").click();
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  assert.equal(await group("dashboard").count(), 1);
  assert.ok(await button("Manage", group("dashboard")).isDisabled());
  assert.equal(await group("file").getAttribute("data-permission-level"), "mixed");
  await search.fill("file:upload");
  await action("file:upload").selectOption("deny");
  assert.equal(await sso.isDisabled(), true);
  assert.equal(await visibleRows.count(), 1);
  assert.equal(await group("file").locator("[data-action]").count(), 1);
  await search.fill("");
  await main.getByLabel("Filter by category").selectOption({ label: "Docs" });
  assert.equal(await group("file").count(), 0);
  await button("Clear filters").click();
  await main.getByRole("button", { name: /^Changed / }).click();
  assert.equal(await visibleRows.count(), 1);
  await review();
  await button("Cancel", dialog).click();
  assert.equal(writes.length, 2);
  await review();
  await commit();
  const body = writes.at(-1).body;
  assert.deepEqual(body.permissions, [{ key: "file:upload", effect: "deny" }]);
  assert.deepEqual(body.pages, []);
  assert.equal(body.samlOnly, false);
  const after = await readState();
  assert.deepEqual(after.pages, before.pages);
  assert.deepEqual(after.services, before.services);
  assert.deepEqual(after.permissions, before.permissions.map((p) => p.permission_key === "file:upload" ? { ...p, effect: "deny" } : p));
  await page.reload();
  await search.fill("file:upload");
  assert.equal(await action("file:upload").inputValue(), "deny");
  await action("file:upload").selectOption("inherit");
  await review();
  await commit();
  assert.equal((await readState()).permissions.some((p) => p.permission_key === "file:upload"), false);
  await search.fill("");
  await main.getByLabel("Filter by category").selectOption({ label: "User Center" });
  await main.getByLabel("Bulk page rule").selectOption("denied");
  await button("Apply to 4 shown pages").click();
  await review();
  assert.doesNotMatch(await dialog.innerText(), /admin:|\bfile:|codex\.access/);
  await dialog.getByRole("button", { name: /^Save \d+ changes/ }).click();
  await suppressed();
  const bulk = writes.at(-1).body;
  assert.ok(bulk.permissions.every((rule) => /^page:(dashboard|profile|security|plan):/.test(rule.key) && rule.effect === "deny"));
  assert.ok(bulk.pages.every((p) => ["dashboard", "profile", "security", "plan"].includes(p.pageKey)));
  await button("Clear filters").click();
  await button("Read only", group("docs")).click();
  await review();
  const dependency = dialog.getByRole("checkbox", { name: /Also allow entry to Docs/ });
  assert.equal(await dependency.isChecked(), false);
  await dependency.check();
  assert.match(await dialog.innerText(), /service:chemvault_docs:access/);
  await dependency.uncheck();
  assert.doesNotMatch(await dialog.innerText(), /service:chemvault_docs:access/);
  await dependency.check();
  await dialog.getByRole("button", { name: /^Save \d+ changes/ }).click();
  await suppressed();
  assert.ok(writes.at(-1).body.permissions.some((permission) => permission.key === "service:chemvault_docs:access"));
  assert.ok(writes.at(-1).body.permissions.every((permission) => permission.key !== "codex.access" && !permission.key.startsWith("admin:")));
}

async function verifySSOAndConflicts() {
  const previous = await readState();
  await sso.click();
  assert.equal(await button("Denied", group("dashboard")).isDisabled(), true);
  await review();
  await db.prepare("UPDATE external_identities SET provider_email='changed@example.test' WHERE id='mail-binding'").run();
  await button("Save 1 change", dialog).click();
  await button("Review latest settings").click();
  await dialog.getByText(/verified mailbox changed/).waitFor();
  assert.ok(await button("Keep edits for review", dialog).isDisabled());
  await button("Discard my draft", dialog).click();
  assert.ok(await sso.isDisabled());
  assert.deepEqual(await readState(), previous);
  await db.prepare("UPDATE external_identities SET provider_email='alpha.fixture@chemvault.science' WHERE id='mail-binding'").run();
  await page.reload();
  await sso.click();
  await review();
  await commit();
  const grant = writes.at(-1).body;
  assert.equal(grant.samlOnly, true);
  assert.equal(grant.expectedSamlMailbox, "alpha.fixture@chemvault.science");
  assert.deepEqual(grant.permissions, [{ key: "codex.access", effect: "allow" }]);
  assert.deepEqual(grant.pages, []);
  const after = await readState();
  assert.deepEqual(after.permissions.filter((item) => item.permission_key !== "codex.access"), previous.permissions);
  assert.deepEqual(after.pages, previous.pages);

  await tab("Pages").click();
  await status("Dashboard").selectOption("active");
  await review();
  await db.prepare("UPDATE page_access SET status='suspended' WHERE page_key='dashboard' AND user_id='alpha'").run();
  const n = writes.length;
  await button("Save 1 change", dialog).click();
  await button("Review latest settings").click();
  assert.match(await dialog.innerText(), /suspended/);
  await button("Keep edits for review", dialog).click();
  assert.equal(writes.length, n + 1);
  await review();
  assert.match(await dialog.innerText(), /suspended/i);
  await commit();
  assert.deepEqual((await readState()).permissions, after.permissions);
  await status("Dashboard").selectOption("inherit");
  for (const code of [403, 404]) {
    options.intercept = errorResponse(code);
    await review();
    await button("Save 1 change", dialog).click();
    await main.getByText("Synthetic error " + code).waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
    await button("Review latest settings").click();
    await button("Keep edits for review", dialog).click();
    assert.equal(await status("Dashboard").inputValue(), "inherit");
  }
  options.intercept = async ({ method, route }) => {
    if (method !== "PATCH") return;
    await route.abort("internetdisconnected");
    return true;
  };
  await review();
  await button("Save 1 change", dialog).click();
  await button("Review latest settings").click();
  await button("Keep edits for review", dialog).click();
  options.intercept = null;
  await review();
  await commit();
  await f.signIn("entry-003");
  await go(root + "operator/permissions");
  assert.ok(await sso.isDisabled());
  assert.ok(await button("Read only", group("dashboard")).isDisabled());
  await go(root + "entry-002/permissions");
  assert.match(await group("dashboard").innerText(), /Blocked by account/);
  await f.signIn("operator");
}

async function verifyScopeRaces() {
  await go(root + "alpha/permissions");
  const previous = await readState();
  await button("Remove direct rule").click();
  await review();
  await commit();
  assert.deepEqual(writes.at(-1).body.permissions, [{ key: "codex.access", effect: "inherit" }]);
  assert.equal(writes.at(-1).body.samlOnly, true);
  assert.deepEqual(await readState(), { ...previous, permissions: previous.permissions.filter((p) => p.permission_key !== "codex.access") });
  assert.match(await main.locator(".workspace-access:has(#codex-access-policy)").innerText(), /No individual grant/);

  await go(root + "entry-005/pages");
  const start = writes.length;
  await status("Docs").selectOption("active");
  await review();
  assert.equal(await dialog.getByRole("checkbox").count(), 0);
  assert.match(await dialog.innerText(), /Page access will remain blocked/);
  await button("Cancel", dialog).click();
  await button("Reset").click();
  await tab("Permissions").click();
  assert.match(await group("admin_users").innerText(), /Console requires an admin role/);
  assert.match(await group("docs").innerText(), /External entry unknown/);
  await button("Read only", group("admin_users")).click();
  await review();
  assert.match(await dialog.innerText(), /administrative user data through the API/);
  assert.equal(await dialog.getByRole("checkbox").count(), 0);
  await button("Cancel", dialog).click();
  await button("Reset").click();
  assert.equal(writes.length, start, "Cancelling the two reviews must not write");

  await button("Read only", group("docs")).click();
  await review();
  const dependency = dialog.getByRole("checkbox", { name: /Also allow entry to Docs/ });
  await dependency.check();
  await db.prepare(`INSERT INTO user_permissions(id, user_id, permission_key, effect, granted_by, created_at)
    VALUES ('conflicting-grant','entry-005','service:chemvault_docs:access','deny','operator','2026')`).run();
  await dialog.getByRole("button", { name: /^Save \d+ changes/ }).click();
  await button("Review latest settings").click();
  await dialog.getByText(/Optional service grants will be removed/).waitFor();
  await button("Keep edits for review", dialog).click();
  await review();
  assert.equal(await dependency.count(), 0);
  assert.doesNotMatch(await dialog.innerText(), /service:chemvault_docs:access/);
  assert.match(await dialog.innerText(), /Page access will remain blocked/);
  assert.equal(writes.length, start + 1);

  let release;
  const held = new Promise((resolve) => { release = resolve; });
  options.intercept = async ({ method }) => { if (method === "PATCH") await held; };
  const request = page.waitForRequest((req) => req.method() === "PATCH");
  const confirm = dialog.getByRole("button", { name: /^Save \d+ changes/ });
  await confirm.click();
  await request;
  try {
    const waiting = dialog.getByRole("button", { name: /Verifying/ });
    await waiting.waitFor();
    assert.ok(await waiting.isDisabled());
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    assert.ok(await dialog.isVisible());
  } finally { release(); }
  await suppressed();
  options.intercept = null;
  assert.equal(writes.length, start + 2);
  assert.ok(writes.at(-1).body.permissions.every((item) => !item.key.startsWith("service:")));
  assert.deepEqual(await sql("SELECT effect FROM user_permissions WHERE id='conflicting-grant'"), [{ effect: "deny" }]);
  assert.match(await group("docs").innerText(), /Blocked by service/);
}

async function verifyResponsive() {
  for (const [width, height] of [[1699,935], [1366,768], [768,1024], [390,844]]) {
    await page.setViewportSize({ width, height });
    await go(root + "beta/permissions");
    await page.evaluate(() => document.fonts.ready);
    await noOverflow("Permissions " + width);
    if (width <= 800) {
      await button("Details").click();
      await main.getByText("System role", {exact: true}).waitFor();
      await noOverflow("Identity " + width);
      await button("Details").click();
    }
    await group("file").locator(".permission-disclosure").click();
    await action("file:delete").focus();
    await action("file:delete").selectOption("deny");
    await noOverflow("Expanded group " + width);
    await snapshot("permission-edit-" + width);
    await review();
    await noOverflow("Change preview " + width);
    await snapshot("review-" + width);
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    await button("Reset").click();
    await suppressed();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "file:delete direct rule");
    await tab("Services").click();
    await status("User Center").waitFor();
    await noOverflow("Services " + width);
    await snapshot("services-" + width);
    await tab("Pages").click();
    await status("Dashboard").waitFor();
    await noOverflow("Pages " + width);
    await snapshot("pages-" + width);
  }
}

try {
  await verifyIdentity();
  console.log("B · Slow and mismatched targets, error states, deep links and operator identity passed");
  await verifyStatusAndScope();
  console.log("C/D · Service block, filtered status batch, inheritance, back navigation and discard passed");
  await verifyPermissions();
  console.log("D · Filtered actions, scoped groups, explicit dependencies, readback and hidden grants passed");
  await verifySSOAndConflicts();
  console.log("E · Protected roles, account restrictions, independent SSO, mailbox race, 403/404/409 and offline retry passed");
  await verifyScopeRaces();
  console.log("B–E · Mixed groups, console roles, SSO reset, stale dependencies and duplicate submission passed");
  await verifyResponsive();
  assert.deepEqual(errors, []);
  console.log("Responsive checks passed", { chromium: f.version, requests: f.requests.length, writes: writes.length });
} catch (error) {
  console.error("Access check failed", error.message.slice(0, 600), "page", page.url(), "errors", errors.map((e) => e.slice(0, 120)));
  await snapshot("failure");
  throw error;
} finally {
  await f.close();
}
