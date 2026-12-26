// Run from the repository root: node tests/browser/overview.mjs [dist] [screenshots]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fixture, origin } from "./fixture.mjs";

const shots = process.argv[3];
if (shots) await mkdir(shots, { recursive: true });
const test = await fixture({ extraUsers: 0, dist: process.argv[2] || "dist" });
const { db, page, errors, options, requests, writes } = test;
const main = page.locator("main");
const dialog = page.getByRole("dialog");
const button = (name, root = main) => root.getByRole("button", { name, exact: true });
const link = (name, root = main) => root.getByRole("link", { name, exact: true });
const heading = (name) => main.getByRole("heading", { name, exact: true });
const entries = main.locator(".audit-entry");
const detail = main.locator(".audit-detail");
const definitions = main.locator(".definition-row");
const sizes = [[1699, 935], [1366, 768], [768, 1024], [390, 844]];
const measurements = [];
const go = (path) => page.goto(origin + path);
const untilHidden = (locator) => locator.waitFor({ state: "hidden" });
const apiResponse = (path, method = "GET") => page.waitForResponse(
  r => new URL(r.url()).pathname === "/api/admin/" + path && r.request().method() === method);
const pager = (range) => main.locator(".admin-pager").getByText(range + " events", { exact: true }).waitFor();
const screenshot = async (name) => {
  if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
const assertRedacted = (data) => {
  assert.ok(!/omit-fixture|private-marker|Removed Member/.test(JSON.stringify(data)), "Unexpected private audit content");
};
const checkFocus = async (locator) => {
  await page.waitForFunction(el => document.activeElement === el, await locator.elementHandle());
  assert.ok(await locator.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }), "Focused control is obscured");
};

async function measure(kind, rows) {
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.evaluate(async () => {
      await document.fonts.ready;
      window.scrollTo(0, 0);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const view = await rows.evaluateAll(nodes => {
      const entry = document.querySelector('main a[href="/admin/audit"]')?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        clippedPanels: [...document.querySelectorAll(".modal-panel,.modal-content,.access-find,.audit-filters")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className),
        fullRows: nodes.filter(el => {
          const r = el.getBoundingClientRect();
          return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight;
        }).length,
        ...(entry ? { auditLinkTop: Math.round(entry.top), auditLinkVisible: entry.bottom <= innerHeight } : {}),
      };
    });
    measurements.push({ kind, width, ...view });
    await screenshot(kind + "-" + width);
    assert.ok(view.overflow <= 1, kind + " exceeds viewport at " + width + "px");
    assert.deepEqual(view.clippedPanels, [], kind + " clips controls at " + width + "px");
  }
  await page.setViewportSize({ width: 1699, height: 935 });
}

async function checkPartialStats(stats) {
  async function refreshWith(action, partial) {
    options.intercept = async ({ route, path }) => {
      if (path !== "/api/admin/stats") return false;
      await route.fulfill({ json: { stats: { ...stats, ...partial } } });
      return true;
    };
    const response = apiResponse("stats");
    await button(action).click();
    await (await response).finished();
  }

  let action = "Refresh";
  for (const invalid of [{ enabledServicesCount: undefined }, { storageUsageMb: null }, { superAdminUsers: -1 },
    { recentAuditLogs: null }, { roleEventsFrom: "2026-02-30" }]) {
    await refreshWith(action, invalid);
    await main.getByRole("alert").waitFor();
    assert.equal(await main.locator(".admin-metrics,.overview-links").count(), 0);
    assert.ok(await heading("Admin overview").isVisible());
    action = "Retry";
  }
  await refreshWith("Retry", { canViewAudit: false, roleEvents: null, roleEventsFrom: null, storageUsageMb: 2.5 });
  await main.getByText(/2.5 MB recorded storage/).waitFor();
  assert.equal(await entries.count(), 0);
  assert.equal(await main.locator('a[href^="/admin/audit"]').count(), 0);
  await refreshWith("Refresh", { recentAuditLogs: [null, { id: "bad", action: {} }, stats.recentAuditLogs[0]],
    mailAdminSyncStatus: { details: { created: 0 } } });
  await main.getByText("Some audit events could not be displayed.").waitFor();
  assert.equal(await entries.count(), 1);
  const sync = main.locator('a[href="/admin/mail-sync"]');
  assert.match(await sync.innerText(), /Unknown source · Result unavailable\s+Unknown/);
  assert.doesNotMatch(await sync.innerText(), /0 created|Mail system|No recorded run/);
  options.intercept = null;
  await button("Refresh").click();
  await entries.nth(9).waitFor();
}

async function checkOverview() {
  // Preserve the 36-event fixture. Include both malformed data and a deleted actor.
  await db.batch([
    db.prepare("UPDATE audit_logs SET details = '{private-marker' WHERE id = 'evt-3'"),
    db.prepare(`UPDATE audit_logs SET actor_user_id = 'former', target_user_id = 'beta', resource_id = 'beta',
      details = '{"result":"unknown","changes":[{"field":"role","before":"private-marker"}]}' WHERE id = 'evt-4'`),
  ]);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  options.intercept = async ({ route, path }) => {
    if (path !== "/api/admin/stats") return false;
    await held;
    await route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE", message: "Totals unavailable" } } });
    return true;
  };
  await go("/admin");
  await heading("Admin overview").waitFor();
  const totals = main.locator(".admin-metrics,.overview-links");
  try {
    await main.getByText("Loading account totals…").waitFor();
    assert.equal(await totals.count(), 0);
    assert.ok(await button("Refresh").isDisabled());
  } finally { release(); }
  await main.getByRole("alert").waitFor();
  assert.equal(await totals.count(), 0);
  options.intercept = null;
  const response = apiResponse("stats");
  await button("Retry").click();
  const { stats } = await (await response).json();
  assertRedacted(stats);
  assert.deepEqual([stats.totalUsers, stats.activeUsers, stats.totalMailAccounts, stats.usersWithMailAccounts,
    stats.usersWithoutMailAccounts, stats.pendingDeletionUsers], [3, 3, 3, 2, 1, 0]);
  assert.equal(requests.filter(r => r.path.startsWith("/api/admin/users")).length, 0);
  await entries.first().waitFor();
  assert.equal(await entries.count(), 10);
  await checkPartialStats(stats);
  assert.match(await main.innerText(), /Account and global status active/);
  assert.match(await main.innerText(), /No recorded run/);
  const metric = label => main.locator(".admin-metrics a,.overview-links a")
    .filter({ has: page.getByText(label, { exact: true }) });
  for (const [name, count] of [["Users", 3], ["Active users", 3], ["Mailboxes", 3],
    ["Users with mail", 2], ["Users without a mailbox", 1], ["Pending deletion", 0],
    ["Admin", 0], ["Super admin", 0], ["Owner", 1]]) {
    assert.equal(await metric(name).locator("strong").innerText(), String(count), name);
  }
  await measure("overview", entries);
  await metric("Last mail sync").click();
  await main.getByText("No manual import has been recorded.").waitFor();
  assert.ok(page.url().endsWith("/admin/mail-sync"));
  await page.goBack();
  await metric("Mailboxes").click();
  const boxes = main.locator(".mail-table tbody tr td:nth-child(2)");
  await boxes.first().waitFor();
  assert.deepEqual((await boxes.allInnerTexts()).sort(), ["alpha", "ops", "ops2"].map(s => s + ".fixture@chemvault.science"));
  await page.goBack();
  const operator = "Casey Admin", assigned = ["Avery Chen", operator];
  for (const [label, names] of [["Users with mail", assigned], ["Users without a mailbox", ["Blair Patel"]],
    ["Owner", [operator]], ["Users", [...assigned, "Blair Patel"]], ["Active users", [...assigned, "Blair Patel"]]]) {
    await metric(label).click();
    const namesInList = main.locator(".user-table tbody tr").getByRole("link");
    await namesInList.first().waitFor();
    assert.deepEqual((await namesInList.allInnerTexts()).sort(), [...names].sort(), label);
    await page.goBack();
  }
  await metric("Pending deletion").click();
  await main.getByRole("searchbox", { name: "Search users" }).waitFor();
  await main.getByText("No matching users", { exact: true }).waitFor();
  assert.equal(await main.locator(".user-table tbody tr").count(), 0);
  await page.goBack();
  await link("Search history").waitFor();
  assert.equal(writes.length, 0);
}

async function checkAudit() {
  const snapshot = entries.first().getByRole("button");
  const summary = await snapshot.ariaSnapshot();
  assert.match(summary, /Permission update.*Casey Admin.*Avery Chen.*Not recorded/);
  assert.ok(summary.length < 500 && !summary.includes("file:delete"));
  await snapshot.press("Enter");
  await heading("Recorded configuration").waitFor();
  assert.equal(await heading("Recorded changes").count(), 0);
  assert.match(await detail.innerText(), /No before-and-after comparison/);
  assert.doesNotMatch(await detail.innerText(), /\b(added|revoked|removed)\b/i);
  assert.ok(await detail.locator("li").count() > 40, "Expected a long legacy permission snapshot");
  assert.ok(await detail.locator("pre").isHidden());
  await detail.locator("summary").press("Enter");
  await detail.locator("pre").waitFor();
  assertRedacted(await detail.innerText());
  const technical = JSON.parse(await detail.locator("pre").innerText());
  assert.equal(technical.details.permissions.length, await detail.locator("li").count());
  await page.setViewportSize({ width: 390, height: 844 });
  await detail.locator("summary").scrollIntoViewIfNeeded();
  await screenshot("audit-legacy-390");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.setViewportSize({ width: 1699, height: 935 });
  await snapshot.press("Space");
  await untilHidden(detail);
  await entries.nth(1).getByRole("button").click();
  await heading("Recorded changes").waitFor();
  assert.match(await detail.innerText(), /Account role\s+Free → Pro/);
  assert.match(await entries.nth(1).innerText(), /Success/);
  assert.match(await entries.nth(2).getByRole("button").ariaSnapshot(), /Status update Not recorded Avery Chen Not recorded/);
  for (const i of [3, 4]) {
    await entries.nth(i).getByRole("button").click();
    await detail.getByText(/No additional configuration/).waitFor();
    assert.equal(await detail.locator(".change-list").count(), 0);
    assertRedacted(await detail.textContent());
  }
  assert.match(await entries.nth(4).innerText(), /Unavailable user\s+Blair Patel\s+Not recorded/);
  const first = apiResponse("audit");
  await link("Search history").click();
  const pageOne = await (await first).json();
  assertRedacted(pageOne);
  await pager("1–25 of 36");
  assert.equal(await entries.count(), 25);
  assert.ok(await button("Previous").isDisabled());
  await measure("audit", entries);
  const second = apiResponse("audit");
  await button("Next").click();
  const pageTwo = await (await second).json();
  await pager("26–36 of 36");
  assert.ok(await button("Next").isDisabled());
  assert.equal(await entries.count(), 11);
  assertRedacted(pageTwo);
  assert.deepEqual([...pageOne.events, ...pageTwo.events].map(e => e.id), Array.from({ length: 36 }, (_, i) => "evt-" + i));
  const actor = main.getByRole("searchbox", { name: "Actor or target" });
  const event = main.getByRole("searchbox", { name: "Event" });
  await actor.fill("blair");
  await event.fill("user.status.update");
  await main.getByLabel("From (UTC)").fill("2026-10-04");
  await main.getByLabel("Through (UTC)").fill("2026-10-04");
  await event.press("Enter");
  await pager("1–1 of 1");
  assert.match(await entries.innerText(), /Blair Patel/);
  await main.getByLabel("From (UTC)").fill("2026-10-03");
  await main.getByLabel("Through (UTC)").fill("2026-10-03");
  await button("Search").click();
  await pager("0–0 of 0");
  await main.getByText("No audit events found.").waitFor();
  options.intercept = async ({ route, path }) => {
    if (path !== "/api/admin/audit") return false;
    await route.abort();
    return true;
  };
  await button("Clear").click();
  await main.getByRole("alert").waitFor();
  assert.equal(await main.getByText("No audit events found.").count(), 0);
  options.intercept = null;
  await button("Retry").click();
  await pager("1–25 of 36");
  await entries.first().getByRole("button").click();
  const account = apiResponse("users/alpha");
  await link("Avery Chen", detail).click();
  assertRedacted((await (await account).json()).auditLogs);
  await heading("Recent audit events").waitFor();
  assert.equal(await entries.count(), 4);
  await link("View history").click();
  await pager("1–25 of 35");
  assert.ok(page.url().endsWith("/admin/users/alpha/audit"));
  assert.doesNotMatch(await main.locator(".audit-list").innerText(), /Blair Patel/);
  await button("Next").click();
  await pager("26–35 of 35");
  assert.equal(writes.length, 0);
}

async function checkRoleEvents() {
  // A matching field alone does not prove a role change. Use today's date for the rolling filter.
  const now = new Date().toISOString();
  for (const [id, delta] of [[1, { before: "free", after: "pro" }], [2, {}], [3, { before: "free", after: "free" }]]) {
    await db.prepare("UPDATE audit_logs SET action='user.update', details=?, created_at=? WHERE id=?")
      .bind(JSON.stringify({ changes: [{ field: "role", ...delta }] }), now, "evt-" + id).run();
  }
  await go("/admin");
  const recent = main.getByRole("link", { name: /Role events/ });
  assert.equal(await recent.locator("strong").innerText(), "1");
  await recent.click();
  await pager("1–1 of 1");
  assert.equal(await main.getByRole("searchbox", { name: "Event" }).inputValue(), "roles");
  await entries.first().getByRole("button").click();
  assert.match(await detail.innerText(), /Account role\s+Free → Pro/);
  assert.equal(writes.length, 0);
}

async function checkNavigation() {
  const current = page.locator("aside .account-navigation a[aria-current=page]");
  assert.deepEqual(await current.allInnerTexts(), ["Audit history"]);
  await page.keyboard.press("Control+k");
  const search = dialog.getByRole("textbox", { name: "Search account pages" });
  await checkFocus(search);
  await search.fill("Permission definitions");
  await page.keyboard.press("Tab");
  await checkFocus(button("Permission definitions /admin/permissions", dialog));
  await page.keyboard.press("Enter");
  await heading("Permission definitions").waitFor();
  assert.deepEqual(await current.allInnerTexts(), ["Permission definitions"]);
  const breadcrumb = main.getByRole("navigation", { name: "Breadcrumb" });
  assert.equal(await link("Admin overview", breadcrumb).getAttribute("href"), "/admin");
  assert.equal(await link("choose a user").getAttribute("href"), "/admin/users");
  await definitions.first().waitFor();
  await measure("definitions", definitions);
  await page.setViewportSize({ width: 390, height: 844 });
  const open = button("Open navigation", page);
  await open.press("Enter");
  await dialog.getByRole("heading", { name: "Account navigation" }).waitFor();
  assert.equal(await link("Permission definitions", dialog).getAttribute("aria-current"), "page");
  assert.equal(await link("Overview", dialog).getAttribute("href"), "/dashboard");
  await page.keyboard.press("Escape");
  await untilHidden(dialog);
  await checkFocus(open);
  await open.press("Enter");
  await link("Audit history", dialog).press("Enter");
  await untilHidden(dialog);
  await pager("1–25 of 36");
  await open.press("Enter");
  assert.equal(await link("Audit history", dialog).getAttribute("aria-current"), "page");
  await link("Permission definitions", dialog).press("Enter");
  await untilHidden(dialog);
  await definitions.first().waitFor();
}

const key = "file:delete";
const definition = (name) => definitions.filter({ has: page.getByText(name, { exact: true }) });
const statement = (sql, ...args) => db.prepare(sql).bind(...args);
const readDefinition = (name) => statement("SELECT id, name, category, description FROM permissions WHERE key=?", name).first();
const audits = async () => (await db.prepare("SELECT action FROM audit_logs WHERE resource_type='permission' ORDER BY action")
  .all()).results.map(row => row.action);
const grants = async () => (await db.prepare("SELECT user_id, permission_key, effect FROM user_permissions ORDER BY id").all()).results;
const catalogSearch = main.getByRole("searchbox", { name: "Search permission definitions" });
const category = main.getByRole("combobox", { name: "Definition category" });
const description = dialog.getByRole("textbox", { name: "Description", exact: true });

async function checkDescription() {
  const original = await readDefinition(key);
  const total = await definitions.count();
  assert.ok(total > 40);
  await catalogSearch.fill(key);
  await category.selectOption("file");
  assert.equal(await definitions.count(), 1);
  await category.selectOption("docs");
  await main.getByText("No permissions found", { exact: true }).waitFor();
  assert.equal(await definitions.count(), 0);
  await button("Clear filters").click();
  assert.equal(await definitions.count(), total);
  await catalogSearch.fill(key);
  const edit = button("Edit description", definition(key));
  await edit.press("Enter");
  await checkFocus(description);
  assert.equal(await description.inputValue(), original.description);
  const save = button("Save description", dialog);
  assert.ok(await save.isDisabled());
  await description.fill("Draft only");
  await page.keyboard.press("Tab");
  await checkFocus(button("Cancel", dialog));
  assert.equal(writes.length, 0);
  await page.keyboard.press("Escape");
  await untilHidden(dialog);
  await checkFocus(edit);
  await edit.click();
  assert.equal(await description.inputValue(), original.description);
  await description.fill("Discard this text");
  await button("Cancel", dialog).click();
  await untilHidden(dialog);
  await checkFocus(edit);
  assert.equal(writes.length, 0);
  assert.deepEqual(await readDefinition(key), original);

  // A second administrator changes the same field while this editor is open.
  const draft = "Allow a user to delete selected files.";
  const concurrent = "A different administrator updated this description.";
  await edit.click();
  await description.fill(draft);
  await statement("UPDATE permissions SET description=? WHERE key=?", concurrent, key).run();
  const conflict = apiResponse("permissions/" + original.id, "PATCH");
  await save.click();
  assert.equal((await conflict).status(), 409);
  await dialog.getByRole("alert").waitFor();
  assert.equal(await description.inputValue(), draft);
  assert.equal((await readDefinition(key)).description, concurrent);
  assert.deepEqual(await audits(), []);
  assert.deepEqual(writes[0].body, { description: draft, expectedDescription: original.description });
  await screenshot("definition-conflict-390");
  const latest = apiResponse("permissions");
  await button("Review latest description", dialog).click();
  assert.equal((await latest).status(), 200);
  await dialog.getByText("Current description · " + concurrent, { exact: true }).waitFor();
  assert.equal(await description.inputValue(), draft);
  assert.equal(writes.length, 1);
  await measure("definition-edit", dialog.locator("textarea"));
  await save.click();
  await untilHidden(dialog);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].body, { description: draft, expectedDescription: concurrent });
  assert.equal((await readDefinition(key)).description, draft);
  assert.deepEqual(await audits(), ["permission.update"]);
  await page.reload();
  await catalogSearch.fill(key);
  await definition(key).getByText(draft, { exact: true }).waitFor();
}

async function checkCreation() {
  const create = button("Create permission");
  const submit = button("Create permission", dialog);
  const input = dialog.getByRole("textbox", { name: "Permission key", exact: true });
  const name = dialog.getByRole("textbox", { name: "Display name", exact: true });
  const custom = "custom:fixture:read";
  const title = "Read local examples";
  const text = "View examples in the synthetic catalog.";
  await create.press("Enter");
  await checkFocus(input);
  await input.fill(custom);
  await name.fill(title);
  await button("Cancel", dialog).click();
  await untilHidden(dialog);
  await checkFocus(create);
  assert.equal(await readDefinition(custom), null);
  assert.equal(writes.length, 2);
  await create.click();
  assert.equal(await name.inputValue(), "");
  assert.equal(await input.inputValue(), "");
  await input.fill(key);
  await name.fill(title);
  await description.fill(text);
  const duplicate = apiResponse("permissions", "POST");
  await submit.click();
  assert.equal((await duplicate).status(), 409);
  await dialog.getByRole("alert").waitFor();
  assert.equal(await name.inputValue(), title);
  assert.equal(await description.inputValue(), text);
  assert.deepEqual(await audits(), ["permission.update"]);
  await input.fill(custom);
  const created = apiResponse("permissions", "POST");
  await submit.click();
  assert.equal((await created).status(), 201);
  await untilHidden(dialog);
  assert.deepEqual(writes.map(w => w.method), ["PATCH", "PATCH", "POST", "POST"]);
  assert.ok(writes.every(w => w.path.startsWith("/api/admin/permissions")));
  assert.equal(await category.inputValue(), "custom");
  assert.equal(await catalogSearch.inputValue(), "");
  assert.equal((await readDefinition(custom)).name, title);
  assert.equal((await readDefinition(custom)).description, text);
  assert.deepEqual(await audits(), ["permission.create", "permission.update"]);
  await page.reload();
  await catalogSearch.fill(title);
  assert.equal(await definitions.count(), 1);
  await definition(custom).getByText(title, { exact: true }).waitFor();
  await definition(custom).getByText(text, { exact: true }).waitFor();
}

try {
  const before = await grants();
  await checkOverview();
  await checkAudit();
  await checkRoleEvents();
  await checkNavigation();
  await checkDescription();
  await checkCreation();
  assert.deepEqual(await grants(), before, "Editing definitions must not change user access");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: test.version, scenarios: ["F", "H (audit)", "Definitions", "Navigation"],
    measurements, writeAttempts: writes.length, committedWrites: (await audits()).length }));
} finally {
  await test.close();
}
