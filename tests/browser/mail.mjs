// Run from the repository root after building the app: node tests/browser/mail.mjs [dist] [screenshot-directory]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fixture, origin } from "./fixture.mjs";

const sizes = [[1699, 935], [1366, 768], [768, 1024], [390, 844]];
const shots = process.argv[3];
if (shots) await mkdir(shots, { recursive: true });
const { db, page, writes, requests, errors, options, close, version } =
  await fixture({ extraUsers: 213, dist: process.argv[2] || "dist" });
const button = (name, root = page) => root.getByRole("button", { name, exact: true });
const dialog = page.getByRole("dialog");
const quota = dialog.getByLabel("Quota (MB)");
const editAlpha = button("Edit mailbox alpha.fixture@chemvault.science");
const newAddress = "illustrative.long.mailbox.address.for.the.directory@test.example.org";
const messages = [];
const measurements = [];

async function inspect(kind, width, height) {
  await page.setViewportSize({ width, height });
  const result = await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rows = [...document.querySelectorAll(".mail-table tbody tr")];
    const panels = [...document.querySelectorAll("[role=dialog],.modal-content,.mail-editor-footer,.mail-table")];
    return {
      overflow: document.documentElement.scrollWidth - innerWidth,
      clipped: panels.filter((p) => p.scrollWidth - p.clientWidth > 1).map((p) => p.className),
      rows: rows.filter((row) => {
        const r = row.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight;
      }).length,
    };
  });
  if (shots) await page.screenshot({ path: join(shots, `${kind}-${width}.png`) });
  assert.ok(result.overflow <= 1, `${kind} ${width} overflows by ${result.overflow}px`);
  assert.deepEqual(result.clipped, [], `${kind} ${width} clips content`);
  measurements.push({ kind, width, ...result });
}

async function allSizes(kind) {
  if (!(await dialog.count())) {
    for (const notification of await button("Dismiss notification").all()) {
      if (await notification.isVisible()) await notification.click();
    }
  }
  for (const [width, height] of sizes) await inspect(kind, width, height);
  await page.setViewportSize({ width: sizes[0][0], height: sizes[0][1] });
}

async function doubleClickSave(name) {
  await button(name, dialog).evaluate((element) => { element.click(); element.click(); });
}

async function openAlpha() {
  await editAlpha.click();
  await page.waitForFunction(() => document.querySelector('[role=dialog] input[type="email"]:focus'));
  assert.equal(await dialog.getByLabel("Mail address", { exact: true }).inputValue(), "alpha.fixture@chemvault.science");
}

try {
  await page.goto(origin + "/admin/mail");
  await editAlpha.waitFor();
  assert.equal(await page.locator(".mail-table tbody tr").count(), 3);
  assert.equal(await page.locator(".mail-table input, .mail-table select").count(), 0);
  await button("Show 2 mailboxes for operator@example.test").first().click();
  await page.getByText("1–2 of 2 mailboxes").waitFor();
  await button("Assign mailbox").click();
  assert.equal(await dialog.getByRole("searchbox").count(), 0);
  await dialog.getByText(/Adding another blocks Codex sign-in/).waitFor();
  await dialog.getByLabel("Mail address", { exact: true }).fill("extra@example.test");
  await dialog.locator(".mail-preview").getByText("operator@example.test").waitFor();
  await button("Cancel", dialog).click();
  await button("Clear filters").click();
  await editAlpha.waitFor();
  const search = page.getByRole("searchbox", { name: "Search mailboxes" });
  await search.fill("no-matching-address");
  await page.getByText("No matching mailboxes").waitFor();
  await button("Clear filters").click();
  await openAlpha();
  await quota.fill("512");
  await quota.press("Tab");
  await dialog.getByText("512 MB", { exact: true }).waitFor();
  await dialog.getByLabel("Mail status").selectOption("suspended");
  assert.match(await dialog.locator(".mail-preview").innerText(), /suspended/);
  await button("Reset", dialog).click();
  assert.equal(await quota.inputValue(), "1024");
  await quota.fill("");
  assert.ok(await button("Save changes", dialog).isDisabled());
  await quota.fill("512");
  await dialog.getByLabel("Aliases").fill("bad");
  assert.ok(await button("Save changes", dialog).isDisabled());
  await button("Cancel", dialog).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await editAlpha.evaluate((el) => document.activeElement === el), true);
  assert.equal(writes.length, 0, "Reading, filtering, invalid input, blur, reset and cancellation must never write");
  messages.push("List filters, one-to-many links, validation, focus restoration and zero incidental writes");

  await openAlpha();
  await quota.fill("512");
  await dialog.getByText("512 MB", { exact: true }).waitFor();
  await db.prepare(`UPDATE mail_accounts SET mailbox_quota_mb = 2048, mail_display_name = 'Concurrent edit',
    updated_at = '2026-11-05T08:00:00.000Z' WHERE id = 'alpha'`).run();
  await doubleClickSave("Save changes");
  await button("Review latest", dialog).click();
  assert.equal(writes[0].body.mailboxQuotaMb, 512);
  await dialog.getByText(/Latest values loaded/).waitFor();
  assert.equal(await quota.inputValue(), "512");
  assert.equal(await dialog.getByLabel("Display name").inputValue(), "Concurrent edit");
  assert.match(await dialog.locator(".mail-preview").innerText(), /2048 MB/);
  assert.equal(writes.length, 1);
  await allSizes("mail-editor");
  await doubleClickSave("Save changes");
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("512 MB", { exact: true }).waitFor();
  assert.equal(writes.length, 2);
  for (const { path, method, body } of writes) {
    assert.equal(path, "/api/admin/mail/accounts/alpha");
    assert.equal(method, "PATCH");
    assert.deepEqual(Object.keys(body).sort(), ["expectedUpdatedAt", "expectedUserUpdatedAt", "mailboxQuotaMb", "userId"]);
    assert.equal(body.mailboxQuotaMb, 512);
  }
  const row = await db.prepare("SELECT * FROM mail_accounts WHERE id = 'alpha'").first();
  assert.equal(row.mailbox_quota_mb, 512);
  assert.equal(row.mail_display_name, "Concurrent edit");
  messages.push("409 conflict, retained draft, explicit review, single submission and authoritative readback");

  await button("Assign mailbox").click();
  await dialog.getByRole("searchbox").fill("Member 213");
  const picker = dialog.getByRole("combobox", { name: "Main account" });
  await picker.selectOption("entry-213");
  await dialog.getByLabel("Mail address", { exact: true }).fill(newAddress);
  await dialog.getByLabel("Display name").fill("Reference mailbox");
  await dialog.getByLabel("Aliases").fill("alias1@example.test, alias2@example.test");
  await doubleClickSave("Assign mailbox");
  const editNew = button("Edit mailbox " + newAddress);
  await editNew.waitFor();
  assert.equal(writes.length, 3);
  assert.equal(writes[2].body.userId, "entry-213");
  assert.equal(writes[2].body.expectedMailboxCount, 0);
  assert.deepEqual(writes[2].body.aliases, ["alias1@example.test", "alias2@example.test"]);
  await page.evaluate(() => scrollTo(0, 0));
  await allSizes("mail-accounts");
  await editNew.click();
  await button("Delete mailbox", dialog).click();
  await dialog.getByText(/Soft delete/).waitFor();
  await button("Cancel", dialog).click();
  await dialog.getByRole("heading", { name: "Edit mailbox" }).waitFor();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await button("Delete mailbox", dialog).evaluate((el) => document.activeElement === el), "Restore delete trigger focus");
  assert.equal(writes.length, 3);
  await button("Delete mailbox", dialog).click();
  await dialog.getByText(/Soft delete/).waitFor();
  await button("Delete mailbox", dialog).click();
  await editNew.waitFor({ state: "hidden" });
  await editAlpha.waitFor();
  assert.equal(writes.length, 4);
  assert.equal(writes[3].method, "DELETE");
  assert.equal(await db.prepare("SELECT mail_status FROM mail_accounts WHERE user_id='entry-213'").first("mail_status"), "deleted");
  assert.equal(await db.prepare("SELECT status FROM users WHERE id='entry-213'").first("status"), "active");
  await page.getByText("Mailbox deleted", { exact: true }).waitFor();
  await button("Dismiss notification").click();
  messages.push("Mailbox assignment beyond user 200, deletion cancellation and confirmed mailbox-only removal");

  await page.getByRole("navigation", { name: "Mail administration" }).getByRole("link", { name: "Mail sync" }).click();
  await page.getByText("No manual import has been recorded.").waitFor();
  await page.getByText("Automatic sync unavailable").waitFor();
  assert.equal(await page.getByRole("button", { name: /API sync|run sync/i }).count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /MAIL_SYSTEM_SYNC_SECRET/);
  await page.getByText("Advanced · Manual JSON import").click();
  const input = page.getByLabel("Mail reference JSON");
  assert.equal(await input.inputValue(), "");
  await page.getByText("Show read-only JSON example").click();
  assert.equal(await input.inputValue(), "");
  await page.getByText("Show read-only JSON example").click();
  const admin = { email: "ref@example.test", name: "Reference" };
  for (const [draft, message] of [
    ["{", /invalid JSON/i], [{ superUsers: {} }, /must be an array/],
    [{ adminUsers: [{ email: "broken" }] }, /valid email/],
    [{ adminUsers: [admin, admin] }, /duplicate/i], [{ adminUsers: [admin], superUsers: [admin] }, /role conflict/i],
  ]) {
    await input.fill(typeof draft === "string" ? draft : JSON.stringify(draft));
    await button("Preview import").click();
    await page.locator(".mail-import [role=alert]").filter({ hasText: message }).waitFor();
  }
  const draft = { adminUsers: [admin], superUsers: [{ email: "second@example.test" }] };
  await input.fill(JSON.stringify(draft));
  await button("Format JSON").click();
  assert.deepEqual(JSON.parse(await input.inputValue()), draft);
  await button("Preview import").click();
  await dialog.getByText("2 reference records validated").waitFor();
  assert.doesNotMatch(await dialog.innerText(), /\d+\s+(created|updated|skipped)/i);
  await allSizes("mail-preview");
  await button("Cancel", dialog).click();
  assert.deepEqual(JSON.parse(await input.inputValue()), draft);
  await page.getByRole("navigation", { name: "Mail administration" }).getByRole("link", { name: "Mailboxes" }).click();
  await button("Stay on page", dialog).click();
  assert.equal(new URL(page.url()).pathname, "/admin/mail-sync");
  assert.deepEqual(JSON.parse(await input.inputValue()), draft);
  assert.equal(writes.length, 4);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM mail_admin_sync").first("n"), 0);
  messages.push("Blank JSON, read-only example, invalid, duplicate and conflicting imports, preview and cancel with zero writes");

  await button("Preview import").click();
  await dialog.getByText("2 reference records validated").waitFor();
  await db.prepare(`INSERT INTO admin_sync_logs (id, source, action, details, created_at)
    VALUES ('other-run', 'mail_system_manual', 'manual_sync', 'invalid', '2026-10-06')`).run();
  await doubleClickSave("Confirm import");
  await page.locator(".mail-import [role=alert]").filter({ hasText: /changed/ }).waitFor();
  await page.locator(".mail-result dd").first().filter({ hasText: /^Unknown$/ }).waitFor();
  assert.equal(writes.length, 5);
  assert.deepEqual(JSON.parse(await input.inputValue()), draft);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM mail_admin_sync").first("n"), 0);
  await button("Preview import").click();
  await doubleClickSave("Confirm import");
  await page.locator(".mail-result dd").first().filter({ hasText: /^2$/ }).waitFor();
  assert.equal(await input.inputValue(), "");
  assert.equal(writes.length, 6);
  assert.equal(writes.at(-1).body.expectedLastRunId, "other-run");
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM mail_admin_sync").first("n"), 2);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM mail_accounts WHERE mail_status!='deleted'").first("n"), 4);
  await page.evaluate(() => scrollTo(0, 0));
  await allSizes("mail-sync");
  messages.push("Stale import conflict, unknown legacy data, explicit retry and confirmed reference-only writes");

  let failOnce = true;
  options.intercept = async ({ route, path }) => {
    if (!failOnce || path !== "/api/admin/mail-sync/manual") return false;
    failOnce = false;
    await route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE" } } });
    return true;
  };
  await page.goto(origin + "/admin/mail-sync");
  await button("Retry").click();
  await page.locator(".mail-result dd").first().filter({ hasText: /^2$/ }).waitFor();
  assert.equal(writes.length, 6);
  await page.getByRole("navigation", { name: "Mail administration" }).getByRole("link", { name: "Mailboxes" }).click();
  await openAlpha();
  await quota.fill("768");
  await page.goBack();
  const guard = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await guard.waitFor();
  await page.keyboard.press("Escape");
  await guard.waitFor({ state: "hidden" });
  assert.equal(await quota.inputValue(), "768");
  await button("Cancel", dialog).click();
  assert.equal(writes.length, 6, "Declining a navigation must keep the draft without saving it");
  messages.push("Direct link, retry and keyboard cancellation preserve drafts without incidental writes");
  await page.goto(origin + "/admin/users/beta");
  await page.getByRole("link", { name: /Mailboxes \(0\)/ }).click();
  await page.getByRole("heading", { name: "No mailboxes assigned" }).waitFor();
  await button("Assign mailbox").click();
  assert.equal(await dialog.getByRole("searchbox").count(), 0);
  await dialog.getByText(/long.address.for.user.directory.layout.testing/).waitFor();
  await dialog.getByLabel("Mail address", { exact: true }).fill(newAddress);
  await allSizes("mail-assignment");
  await button("Cancel", dialog).click();
  await db.prepare("UPDATE mail_accounts SET aliases='invalid' WHERE id='alpha'").run();
  await button("Show all mailboxes").click();
  await page.getByText("Aliases unavailable").waitFor();
  await editAlpha.click();
  await dialog.getByText(/Stored aliases could not be read/).waitFor();
  assert.ok(await dialog.getByLabel("Aliases").isDisabled());
  assert.ok(await dialog.getByLabel("Mail address", { exact: true }).isDisabled());
  assert.ok(await quota.isEnabled());
  await button("Cancel", dialog).click();
  assert.equal(writes.length, 6);
  assert.ok(requests.every(({ path }) => path !== "/api/admin/mail-sync/run"));
  assert.deepEqual(errors, []);
  messages.push("Verified unassigned owner from user details, malformed legacy aliases and no automatic sync calls");
  console.log(JSON.stringify({ browser: version, messages, measurements, requests: requests.length, writes: writes.length }, null, 2));
} catch (error) {
  if (shots) await page.screenshot({ path: join(shots, "mail-failure.png") }).catch(() => {});
  console.error("Verified stages", messages, "page errors", errors);
  throw error;
} finally {
  await close();
}
