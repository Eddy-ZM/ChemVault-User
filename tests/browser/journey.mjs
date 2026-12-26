// One uninterrupted admin session, starting from the overview. Real local
// handlers and a new temporary database are used for each browser run.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fixture, origin } from "./fixture.mjs";

const shots = process.argv[3];
if (shots) await mkdir(shots, { recursive: true });
const f = await fixture({ dist: process.argv[2] || "dist", extraUsers: 0 });
const { page, db, errors, writes } = f;
const main = page.locator("main");
const dialog = page.getByRole("dialog");
const button = (name, region = main) => region.getByRole("button", { name, exact: true });
const link = (name, region = main) => region.getByRole("link", { name, exact: true });
const tabs = main.getByRole("navigation", { name: "Managed user" });
const events = main.locator(".audit-entry");
const snapshot = async (name) => {
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  if (shots) await page.screenshot({ path: join(shots, name + ".png") });
};
async function inspectEvent(label, expected) {
  const event = events.filter({ hasText: label }).first();
  await event.getByRole("button").click();
  const changes = event.locator(".change-list");
  await changes.waitFor();
  assert.match(await changes.innerText(), expected);
  for (const name of ["Casey Admin", "Avery Chen", "Success"]) {
    assert.ok((await event.getByRole("button").innerText()).includes(name), name);
  }
}
try {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(origin + "/admin");
  await main.locator(".admin-metrics a").filter({ hasText: "Users with mail" }).click();
  const search = main.getByRole("searchbox", { name: "Search users" });
  await search.fill("Avery");
  await main.getByText(/1–1 of 1 user/).waitFor();
  await link("Avery Chen").click();
  const dashboard = main.locator('[data-access-key="dashboard"]');
  await dashboard.getByText("Blocked by service").waitFor();
  await main.getByRole("button", { name: /^Blocked / }).click();
  await dashboard.getByRole("link", { name: /User Center/ }).click();
  const service = main.getByLabel("User Center direct status");
  assert.equal(await service.inputValue(), "suspended");
  await service.selectOption("active");
  await button("Review changes").click();
  await dialog.getByText("Dashboard", { exact: true }).waitFor();
  assert.match(await dialog.innerText(), /Avery Chen/);
  assert.equal(writes.length, 0);
  await snapshot("service-review");
  await button("Save 1 change", dialog).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await service.inputValue(), "active");
  await link("Overview", tabs).click();
  await dashboard.getByText("Allowed", { exact: true }).waitFor();
  await inspectEvent("Service access update", /suspended\s*→\s*active/i);

  await link("Mailboxes (1)").click();
  await button("Edit mailbox alpha.fixture@chemvault.science").click();
  const quota = dialog.getByLabel("Quota (MB)");
  assert.equal(await quota.inputValue(), "1024");
  await quota.fill("2048");
  await quota.press("Tab");
  await dialog.getByText("2048 MB", { exact: true }).waitFor();
  await snapshot("mail-review");
  assert.equal(writes.length, 1);
  await button("Save changes", dialog).click();
  await dialog.waitFor({ state: "hidden" });
  await main.getByText(/2,?048 MB/).first().waitFor();
  await link("alpha@example.test").first().click();
  await main.locator(".account-facts").getByText(/2,?048 MB/).waitFor();
  await link("Audit", tabs).click();
  await inspectEvent("Mailbox update", /Mailbox quota\s+1024 MB\s*→\s*2048 MB/);
  await snapshot("account-audit");
  await link("Back to users").click();
  await main.getByText(/1–1 of 1 user/).waitFor();
  assert.equal(await search.inputValue(), "Avery");
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Avery Chen");
  assert.ok(!page.url().includes("Avery") && !page.url().includes("example.test"));
  await button("Reset filters").click();
  await link("Blair Patel").waitFor();
  assert.deepEqual(writes.map(({ path, method }) => [method, path]), [
    ["PATCH", "/api/admin/users/alpha/services"], ["PATCH", "/api/admin/mail/accounts/alpha"],
  ]);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM audit_logs").first("n"), 38);
  assert.deepEqual(errors, []);
  console.log("Overview → user → service → Mail → user audit → restored list passed", {
    chromium: f.version, requests: f.requests.length, confirmedChanges: writes.length,
  });
} catch (error) {
  console.error(error.message.slice(0, 380), new URL(page.url()).pathname);
  if (shots) await page.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await f.close();
}
