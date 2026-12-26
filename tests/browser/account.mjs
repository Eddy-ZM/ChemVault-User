// Smoke-check the existing public routes, signed-in account and console boundary.
// No credentials are entered. The fixture never follows a provider redirect.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fixture, origin } from "./fixture.mjs";

const shots = process.argv[3];
if (shots) await mkdir(shots, { recursive: true });
const app = await fixture({
  dist: process.argv[2] || "dist", dev: process.env.ADMIN_TEST_DEV === "1", actor: null, extraUsers: 5,
});
const { page, db, requests, writes, errors, signIn } = app;
const main = page.locator("main");
const modal = page.getByRole("dialog");
const button = (name, region = page) => region.getByRole("button", { name, exact: true });
const heading = (name) => page.getByRole("heading", { name, exact: true }).first().waitFor();
const snapshot = async (name) => {
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, "Page overflow · " + name);
  if (shots) await page.screenshot({ path: join(shots, name + ".png") });
};
const go = async (path, title) => {
  await page.goto(origin + path);
  await heading(title);
};
const current = page.locator("aside nav [aria-current=page]");
const noAdmin = async (region) => {
  assert.equal(await region.locator('a[href^="/admin"]').count(), 0);
  assert.doesNotMatch(await region.innerText(), /Administration|Admin overview|Permission definitions|Audit history/);
};

try {
  await go("/admin/users", "Sign in");
  assert.equal(new URL(page.url()).pathname, "/login");
  assert.equal(await page.locator('input[autocomplete="current-password"]').count(), 1);
  const register = page.getByRole("link", { name: "Create account", exact: true });
  assert.ok((await register.getAttribute("href")).includes("/register"));
  for (const name of ["Apple Account", "Google", "GitHub", "Microsoft", "ChemVault Mail"]) {
    await button("Continue with " + name).waitFor();
  }
  await button("Password help").click();
  await modal.getByRole("heading", { name: "Get help signing in" }).waitFor();
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  await button("Continue with ChemVault Mail").click();
  await page.getByText(/Mail sign-in is unavailable/).waitFor();
  assert.ok(requests.every(({ path }) => !path.endsWith("/start")));
  await go("/login?sso=google_invalid_state", "Sign in");
  await page.getByText(/Google login was blocked/).waitFor();
  const destination = "https://user.chemvault.science/saml/openai/continue?flow=" + "x".repeat(22);
  await go("/login?returnTo=" + encodeURIComponent(destination), "Sign in");
  await page.getByText("Sign in to continue to OpenAI.").waitFor();
  await snapshot("login-1699");
  await page.setViewportSize({ width: 390, height: 844 });
  await snapshot("login-390");
  assert.equal(writes.length, 0);
  console.log("Sign-in, password help, provider buttons, missing Mail configuration and SSO context passed");

  // A signed-in User Center route still works when a separate service gate is suspended.
  await signIn("alpha");
  await go("/login?returnTo=%2Fdashboard", "Account overview");
  await heading("Usage this month");
  await heading("Avery Chen");
  assert.equal(new URL(page.url()).pathname, "/dashboard");
  await snapshot("account-390");
  await button("Open navigation").press("Enter");
  await modal.getByRole("heading", { name: "Account navigation" }).waitFor();
  await noAdmin(modal);
  await button("Find a page", modal).click();
  await modal.getByLabel("Search account pages").fill("admin");
  await modal.getByText("No pages match your search.").waitFor();
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1699, height: 935 });
  await noAdmin(page.locator("aside"));
  await snapshot("account-1699");
  for (const [label, title] of [["Profile","Profile"], ["Security","Security"], ["Plan and usage","Plan and usage"], ["Connected services","Connected services"]]) {
    await page.locator("aside").getByRole("link", { name: label, exact: true }).click();
    await heading(title);
    assert.equal(await current.innerText(), label);
  }
  await main.getByLabel("Search services").fill("unlikely-service-that-does-not-exist");
  await heading("No services found");
  await go("/dashboard", "Account overview");
  await page.keyboard.press("Control+k");
  const search = modal.getByLabel("Search account pages");
  await search.fill("permission");
  await modal.getByText("No pages match your search.").waitFor();
  await search.fill("profile");
  await modal.getByRole("button", { name: /Profile settings/ }).press("Enter");
  await heading("Profile");
  const before = requests.length;
  await go("/admin", "403 Forbidden");
  assert.ok(requests.slice(before).every(({ path }) => !path.startsWith("/api/admin/")));
  await noAdmin(page.locator("aside"));

  // Giving policy grants alone cannot add the role-gated admin application.
  for (const key of ["service:chemvault_admin:access", "page:admin_users:view", "admin:users:view"]) {
    await db.prepare("INSERT INTO user_permissions(id,user_id,permission_key,effect,created_at) VALUES (?, 'entry-005', ?, 'allow','2026')")
      .bind("case-" + key, key).run();
  }
  await signIn("entry-005");
  await go("/admin/users", "403 Forbidden");
  await noAdmin(page.locator("aside"));
  await signIn("operator");
  await go("/admin/users/entry-005/permissions", "Member 005");
  const usersPage = main.locator('[data-permission-page="admin_users"]');
  assert.match(await usersPage.innerText(), /Allowed/);
  assert.match(await usersPage.innerText(), /Console requires an admin role/);

  // The existing account role "admin" still opens the console without a system admin role.
  await db.prepare("UPDATE users SET role='admin' WHERE id='beta'").run();
  await signIn("beta");
  await go("/admin", "Admin overview");
  await heading("Items to review");
  assert.equal(await current.innerText(), "Admin overview");
  assert.ok(requests.some(({ path }) => path === "/api/admin/stats"));
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log("Personal routes, mobile navigation, Ctrl K, ordinary and legacy account roles passed", {
    chromium: app.version, requests: requests.length, writes: writes.length,
  });
} catch (error) {
  console.error("Account check failed", error.message.slice(0, 420), "page", new URL(page.url()).pathname);
  if (shots) await page.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await app.close();
}
