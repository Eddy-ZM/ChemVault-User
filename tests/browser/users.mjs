// Run from the repository root after building. Only synthetic, in-process data.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fixture, origin } from "./fixture.mjs";

const dist = process.argv[2] || "dist";
const evidence = process.argv[3];
if (evidence) await mkdir(evidence, { recursive: true });
const env = await fixture({ extraUsers: 213, dist });
const { page, db, options, writes, errors } = env;
const listUrl = origin + "/admin/users";
const table = page.locator(".user-table");
const rows = table.locator("tbody tr");
const search = page.getByRole("searchbox", { name: "Search users" });
const dialog = page.getByRole("dialog");
const button = (name, within = page) => within.getByRole("button", { name, exact: true });
const field = (name) => ["Account role", "System role", "Status"].includes(name)
  ? dialog.getByRole("combobox", { name, exact: true }) : dialog.getByLabel(name, { exact: true });
const user = (name) => table.getByRole("link", { name, exact: true });
const row = (name) => rows.filter({ has: page.getByRole("link", { name, exact: true }) });
const option = (name) => page.getByRole("menuitem", { name, exact: true });
const viewports = [[1699, 935], [1366, 768], [768, 1024], [390, 844]];
const measurements = [];
const waitForRange = (text) => page.locator(".user-list-tools").filter({ hasText: text }).waitFor();
const closeModal = () => dialog.waitFor({ state: "hidden" });
const more = (name) => button("More actions for " + name).click();
const snapshot = async (name) => {
  if (evidence) await page.screenshot({ path: join(evidence, name + ".png") });
};
const assertNoOverflow = async (label) => {
  const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth,
    ...Array.from(document.querySelectorAll(".modal-panel,.modal-content"), (node) => node.scrollWidth - node.clientWidth)));
  assert.ok(overflow < 2, label + " overflows by " + overflow + "px");
};

async function checkDirectory() {
  await page.goto(listUrl);
  await waitForRange("1–25 of 217 users");
  assert.equal(await rows.count(), 25);
  assert.equal(await table.locator("select, input").count(), 0);
  assert.ok(await button("Edit account for Casey Admin").isDisabled());
  for (const [width, height] of viewports) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    await assertNoOverflow("Directory " + width);
    const metrics = await rows.evaluateAll((items) => {
      const rect = (node) => node.getBoundingClientRect();
      return {
        completeRows: items.filter((node) => rect(node).top >= 0 && rect(node).bottom <= innerHeight).length,
        wrappedActions: items.filter((node) => {
          const [edit, menu] = node.querySelectorAll(".user-row-tools button");
          return Math.abs(rect(edit).top - rect(menu).top) > 3;
        }).length,
        clipped: items.filter((node) => [...node.querySelectorAll("td")].some((td) => td.scrollWidth > td.clientWidth + 1)).length,
      };
    });
    measurements.push({ width, ...metrics });
    assert.ok(metrics.completeRows > 0, "No rows fit on " + width);
    assert.equal(metrics.wrappedActions, 0, "Action column wrapped at " + width);
    assert.equal(metrics.clipped, 0, "A cell overflowed at " + width);
    await snapshot("users-" + width);
    if (width === 390) {
      await button("Filters").click();
      await page.locator(".user-filters").getByRole("combobox", { name: "System role" }).selectOption("staff");
      await waitForRange("1–1 of 1 user");
      await user("Blair Patel").waitFor();
      await button("Filters (1)").click();
      await assertNoOverflow("Compact filters");
      await button("Reset filters").click();
      await waitForRange("1–25 of 217 users");
    }

    await button("Edit account for Blair Patel").click();
    await field("Account role").selectOption("admin");
    await assertNoOverflow("Edit account " + width);
    await snapshot("edit-user-" + width);
    await button("Review changes", dialog).click();
    await assertNoOverflow("Review account " + width);
    if (width === 390) await page.keyboard.press("Escape");
    else await button("Back to edit", dialog).click();
    await dialog.locator("select:focus").waitFor();
    assert.equal(await field("Account role").inputValue(), "admin");
    await button("Cancel", dialog).click();
    await closeModal();
    await button("Add user").click();
    await dialog.getByRole("checkbox").check();
    await assertNoOverflow("Add user " + width);
    await snapshot("add-user-" + width);
    const bounds = await button("Create account", dialog).boundingBox();
    assert.ok(bounds && bounds.y + bounds.height <= height, "Create footer is not visible");
    await button("Cancel", dialog).click();
    await closeModal();
  }
  assert.equal(writes.length, 0, "Viewing or canceling editor dialogs wrote data");
  await page.setViewportSize({ width: 1366, height: 768 });
  await button("More actions for Avery Chen").focus();
  await page.keyboard.press("ArrowDown");
  await option("Permissions").waitFor();
  assert.ok(await option("Permissions").evaluate((node) => document.activeElement === node));
  await page.keyboard.press("End");
  assert.ok(await option("Delete user").evaluate((node) => document.activeElement === node));
  await page.keyboard.press("Escape");
  assert.ok(await button("More actions for Avery Chen").evaluate((node) => document.activeElement === node));
}

async function checkHistoryAndPagination() {
  const seen = [];
  for (let index = 1; index <= 9; index++) {
    await waitForRange("Page " + index + " of 9");
    seen.push(...await rows.locator(".user-name").evaluateAll((links) => links.map((link) => link.pathname)));
    if (index < 9) await button("Next page").click();
  }
  assert.equal(seen.length, 217);
  assert.equal(new Set(seen).size, 217);
  assert.ok(seen.at(-1).endsWith("/entry-001"));
  await waitForRange("201–217 of 217 users");
  assert.ok(await button("Next page").isDisabled());
  await waitForRange("End of results");

  const link = user("Member 004");
  await link.scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => window.scrollY);
  assert.ok(y > 0);
  await link.click();
  await page.locator('[data-managed-user="entry-004"]').waitFor();
  await page.goBack();
  await waitForRange("Page 9 of 9");
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Member 004");
  assert.ok(Math.abs((await page.evaluate(() => scrollY)) - y) < 3, "Scroll position was lost");

  await button("Reset filters").click();
  await waitForRange("Page 1 of 9");
  await search.fill("alpha@example.test");
  await page.locator(".user-filters").getByRole("combobox", { name: "Status", exact: true }).selectOption("active");
  await waitForRange("1–1 of 1 user");
  assert.equal(await rows.count(), 1);
  assert.equal(page.url(), listUrl);
  await user("Avery Chen").click();
  const navigation = page.getByRole("navigation", { name: "Managed user" });
  await navigation.getByRole("link", { name: "Permissions" }).click();
  await page.waitForURL(listUrl + "/alpha/permissions");
  await navigation.getByRole("link", { name: "Services" }).click();
  await page.waitForURL(listUrl + "/alpha/services");
  for (const path of ["/alpha/permissions", "/alpha", ""]) {
    await page.goBack();
    await page.waitForURL(listUrl + path);
  }
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Avery Chen");
  assert.equal(await search.inputValue(), "alpha@example.test");
  assert.equal(await page.locator(".user-filters").getByRole("combobox", { name: "Status", exact: true }).inputValue(), "active");
  assert.equal(await rows.count(), 1);
  await user("Avery Chen").click();
  await navigation.getByRole("link", { name: "Pages" }).click();
  await page.getByRole("link", { name: "Back to users" }).click();
  await waitForRange("1–1 of 1 user");
  assert.equal(await search.inputValue(), "alpha@example.test");
  await button("Reset filters").click();
  await waitForRange("1–25 of 217 users");
  assert.equal(await search.inputValue(), "");
  assert.equal(writes.length, 0);
}

async function checkSearchAndRetry() {
  const release = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  options.intercept = async ({ url, route }) => {
    if (url.searchParams.get("q") !== "old-result") return false;
    delayed.resolve();
    await release.promise;
    await route.fulfill({ json: { users: [], page: 1, pageSize: 25, total: 0 } }).catch(() => {});
    delivered.resolve();
    return true;
  };
  const timeout = setTimeout(() => {
    delayed.reject(new Error("Delayed request did not start"));
    delivered.reject(new Error("Delayed request did not finish"));
  }, 8000);
  try {
    await search.fill("old-result");
    await delayed.promise;
    await search.fill("Blair");
    await waitForRange("1–1 of 1 user");
    release.resolve();
    await delivered.promise;
  } finally {
    clearTimeout(timeout);
    release.resolve();
  }
  await user("Blair Patel").waitFor();
  await search.fill("absent");
  await page.getByRole("heading", { name: "No matching users" }).waitFor();
  await button("Clear filters").click();
  await waitForRange("1–25 of 217 users");

  options.intercept = async ({ path, route }) => {
    if (path !== "/api/admin/users") return false;
    await route.abort("internetdisconnected");
    return true;
  };
  await search.fill("Avery");
  await button("Retry").waitFor();
  assert.equal(await rows.count(), 0);
  assert.equal(await page.getByRole("heading", { name: "No matching users" }).count(), 0);
  options.intercept = null;
  await button("Retry").click();
  await waitForRange("1–1 of 1 user");

  options.intercept = async ({ path, route }) => {
    if (path !== "/api/admin/users") return false;
    await route.fulfill({ json: { users: [], page: 1, pageSize: 25, total: 0 } });
    return true;
  };
  await button("Reset filters").click();
  await page.getByRole("heading", { name: "No users yet" }).waitFor();
  options.intercept = null;
  await page.goto(listUrl + "?status=deletion_pending");
  await user("Member 001").waitFor();
  assert.equal(await rows.count(), 1);
  await page.goto(listUrl + "?mail=unassigned");
  await waitForRange("1–25 of 214 users");
  await user("Blair Patel").waitFor();
  assert.equal(await user("Avery Chen").count(), 0);
  await button("Reset filters").click();
  await waitForRange("1–25 of 217 users");
  assert.equal(writes.length, 0);
}

async function checkEditLinkAndGuard() {
  await search.fill("Blair");
  await waitForRange("1–1 of 1 user");
  await user("Blair Patel").click();
  await page.getByRole("link", { name: "Edit roles and status" }).click();
  await dialog.getByText(/Blair Patel/).waitFor();
  assert.equal(await search.inputValue(), "Blair");
  await field("System role").selectOption("service_admin");
  await page.goBack();
  const warning = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await warning.waitFor();
  await page.keyboard.press("Escape");
  await warning.waitFor({ state: "hidden" });
  assert.equal(await field("System role").inputValue(), "service_admin");
  await button("Cancel", dialog).click();
  await closeModal();
  await button("Reset filters").click();
  await waitForRange("1–25 of 217 users");
  assert.equal(writes.length, 0);
}

async function checkEdits() {
  const edit = button("Edit account for Blair Patel");
  await edit.click();
  assert.deepEqual(await field("Status").locator("option").evaluateAll((opts) => opts.map((opt) => opt.value)),
    ["active", "suspended", "disabled"]);
  await field("System role").selectOption("admin");
  await field("Account role").focus();
  await button("Review changes", dialog).click();
  await button("Back to edit", dialog).click();
  await button("Reset", dialog).click();
  assert.equal(await field("System role").inputValue(), "staff");
  await field("System role").selectOption("admin");
  await button("Review changes", dialog).click();
  assert.equal(writes.length, 0);

  // Another editor changed a different field. No automatic overwrite.
  await db.exec("UPDATE users SET role='pro', updated_at='changed' WHERE id='beta'");
  await button("Confirm changes", dialog).click();
  await button("Review latest", dialog).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(await db.prepare("SELECT system_role FROM users WHERE id='beta'").first("system_role"), "staff");
  await button("Review latest", dialog).click();
  await dialog.getByText(/Latest account loaded/).waitFor();
  assert.equal(await field("System role").inputValue(), "admin");
  assert.equal(await field("Account role").inputValue(), "pro");
  await button("Review changes", dialog).click();
  await button("Confirm changes", dialog).click();
  await closeModal();
  await row("Blair Patel").filter({ hasText: "Admin" }).waitFor();
  assert.equal(writes.length, 2);
  assert.equal("role" in writes[1].body, false);
  assert.equal(writes[1].body.expectedUserId, "beta");

  for (const status of [403, 404, 200]) {
    options.intercept = async ({ route, method }) => {
      if (method !== "PATCH") return false;
      // A stale success response must not clear drafts or announce a saved change.
      const json = status === 200 ? { user: { id: "beta", role: "pro" } }
        : { error: { code: "VALIDATION_ERROR", message: "Save unavailable" } };
      await route.fulfill({ status, json });
      return true;
    };
    await edit.click();
    await field("Account role").selectOption("free");
    await button("Save changes", dialog).click();
    await dialog.getByRole("alert").waitFor();
    await button("Review latest", dialog).waitFor();
    assert.equal(await field("Account role").inputValue(), "free");
    await button("Cancel", dialog).click();
    await closeModal();
  }
  options.intercept = null;
  assert.equal(await db.prepare("SELECT role FROM users WHERE id='beta'").first("role"), "pro");
}

async function checkAssignment() {
  const before = writes.length;
  await more("Blair Patel");
  await option("Assign mailbox").click();
  await field("Mailbox quota (MB) *").fill("700");
  await field("Mail address *").focus();
  await button("Cancel", dialog).click();
  await closeModal();
  assert.equal(writes.length, before);
  await more("Blair Patel");
  await option("Assign mailbox").click();
  await field("Mail address *").fill("beta-manual@example.test");
  await field("Mailbox quota (MB) *").fill("700");
  await db.exec("UPDATE users SET updated_at='later' WHERE id='beta'");
  await button("Assign mailbox", dialog).click();
  await button("Review latest", dialog).click();
  await dialog.getByText(/Latest account loaded/).waitFor();
  assert.equal(await field("Mail address *").inputValue(), "beta-manual@example.test");
  assert.equal(await field("Mailbox quota (MB) *").inputValue(), "700");
  await button("Assign mailbox", dialog).click();
  await closeModal();
  await row("Blair Patel").filter({ hasText: "beta-manual@example.test" }).waitFor();
  assert.equal(writes.length, before + 2);
  assert.equal(writes.at(-1).body.expectedUserUpdatedAt, "later");
  assert.equal(writes.at(-1).body.expectedMailboxCount, 0);
  assert.equal(await db.prepare("SELECT mailbox_quota_mb FROM mail_accounts WHERE mail_address='beta-manual@example.test'").first("mailbox_quota_mb"), 700);
}

async function checkCreateAndDelete() {
  const before = writes.length;
  await button("Add user").click();
  await field("Display name *").fill("First name");
  await field("Primary email *").fill("first@example.test");
  await dialog.getByRole("checkbox").check();
  await field("Mail address *").fill("handpicked@example.test");
  await field("Mail display name").fill("Handpicked");
  await field("Display name *").fill("New local account");
  await field("Primary email *").fill("manual@example.test");
  await field("Mailbox quota (MB) *").fill("512");
  await dialog.getByLabel(/^Aliases/).fill("invalid");
  await button("Create account", dialog).click();
  await dialog.getByRole("alert").waitFor();
  assert.equal(writes.length, before);
  assert.equal(await field("Mail display name").inputValue(), "Handpicked");
  assert.equal(await field("Mail address *").inputValue(), "handpicked@example.test");
  assert.equal(await field("Primary email *").inputValue(), "manual@example.test");
  await dialog.getByLabel(/^Aliases/).fill("alternative@example.test");
  await field("Account role").selectOption("admin");
  await button("Review access", dialog).click();
  assert.equal(writes.length, before);
  await page.keyboard.press("Escape");
  await dialog.locator("input:focus").waitFor();
  assert.equal(await field("Mail address *").inputValue(), "handpicked@example.test");
  await field("Account role").selectOption("free");
  await button("Create account", dialog).click();
  await closeModal();
  await user("New local account").waitFor();
  assert.equal(writes.length, before + 1);
  assert.equal(writes.at(-1).method, "POST");
  assert.equal(await db.prepare("SELECT mailbox_quota_mb FROM mail_accounts WHERE mail_address='handpicked@example.test'").first("mailbox_quota_mb"), 512);

  await more("New local account");
  await option("Delete user").click();
  await button("Cancel", dialog).click();
  assert.equal(writes.length, before + 1);
  assert.ok(await button("More actions for New local account").evaluate((el) => document.activeElement === el));
  await more("New local account");
  await option("Delete user").click();
  await button("Delete user", dialog).click();
  await closeModal();
  await row("New local account").filter({ hasText: /deletion pending/i }).waitFor();
  assert.equal(writes.length, before + 2);
  assert.equal(writes.at(-1).body.expectedStatus, "active");
  assert.ok(await button("Edit account for New local account").isDisabled());
  const subject = writes.at(-1).body.expectedUserId;
  await user("New local account").click();
  await button("Retry cleanup").click();
  await button("Cancel", dialog).click();
  assert.equal(writes.length, before + 2);
  await button("Retry cleanup").click();
  await button("Retry deletion", dialog).click();
  await closeModal();
  assert.equal(writes.length, before + 3);
  assert.equal(writes.at(-1).method, "POST");
  assert.equal(writes.at(-1).body.expectedUserId, subject);
  assert.equal(await db.prepare("SELECT status FROM users WHERE id=?").bind(subject).first("status"), "deletion_pending");
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM lifecycle_jobs WHERE subject_user_id=?").bind(subject).first("n"), 2);
  await page.getByRole("link", { name: "Back to users" }).click();
  await row("New local account").filter({ hasText: /deletion pending/i }).waitFor();
  await more("New local account");
  await option("Force local removal").click();
  await button("Cancel", dialog).click();
  assert.equal(writes.length, before + 3);
  await more("New local account");
  await option("Force local removal").click();
  await button("Force local removal", dialog).click();
  await closeModal();
  await waitForRange("1–25 of 217 users");
  assert.equal(writes.length, before + 4);
  assert.equal(writes.at(-1).body.expectedStatus, "deletion_pending");
  assert.equal(await user("New local account").count(), 0);
  assert.equal(await db.prepare("SELECT id FROM users WHERE email='manual@example.test'").first("id"), null);
}

try {
  await checkDirectory();
  await checkHistoryAndPagination();
  await checkSearchAndRetry();
  await checkEditLinkAndGuard();
  await checkEdits();
  await checkAssignment();
  await checkCreateAndDelete();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: env.version, measurements, scenarios: ["A", "G", "I (users)"], writes: writes.length }));
} finally {
  await env.close();
}
