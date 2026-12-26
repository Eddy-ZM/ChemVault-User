# Admin browser regression tests

Run these scripts from the repository root with Node 22. They use real Chromium and synthetic data. The application never imports the browser fixture. No deployed site, account, remote D1 binding or local secrets are needed.

## Set up a fresh checkout

Install the root packages and the separate browser test package. Skip the Chromium install if the matching Playwright headless shell is already cached.

```powershell
npm ci
npm ci --prefix tests/browser
node tests/browser/node_modules/playwright-core/cli.js install chromium --only-shell
npm run build
```

## Run all six journeys

Use a fresh PowerShell session for the following commands. The first pass uses the built Pages Functions bundle, Miniflare, workerd and temporary D1. The second calls the handlers directly with local SQLite. Each script creates and disposes of its own data. The final argument is an optional screenshot directory.

```powershell
$env:WRANGLER_SEND_METRICS = 'false'
$env:ADMIN_TEST_DEV = '0'
foreach ($backend in '1', '0') {
  $env:ADMIN_TEST_WORKER = $backend
  foreach ($suite in 'users', 'access', 'mail', 'overview', 'account', 'journey') {
    node "tests/browser/$suite.mjs" dist ".cache/admin-browser/$backend/$suite"
    if ($LASTEXITCODE -ne 0) { throw "Failed $suite on backend $backend" }
  }
}
```

| Suite | Main checks |
| --- | --- |
| [users](users.mjs) | Filter history, focus, pagination beyond 200, create, roles, status and deletion |
| [access](access.mjs) | Target changes, blocked services, filtering, inheritance, batches, independent SSO, conflicts and retries |
| [mail](mail.mjs) | Assignment, quota, aliases, deletion, manual import, validation and readback |
| [overview](overview.mjs) | Distinct counts, drill-down, audit, definitions and navigation |
| [account](account.mjs) | Personal routes, operator roles, mobile navigation, sign-in links and SSO context |
| [journey](journey.mjs) | Overview to user, service edit, Mail quota, audit and return to the same filtered list |

The fixture intercepts browser requests and restricts them to local test routes. It injects failures and stale responses for specific assertions. A write count includes deliberately rejected requests. The scripts check the resulting saved state separately. They never sign in to a provider, deliver mail or run an external sync.

## Check the Vite development UI

Start Vite in one terminal. The host and port must match [fixture.mjs](fixture.mjs).

```powershell
npm run dev -- --host 127.0.0.1 --port 4179 --strictPort --clearScreen false
```

In a second terminal, run the two suites that support development assets. API calls still use local handlers and synthetic sessions.

```powershell
$env:ADMIN_TEST_WORKER = '0'
$env:ADMIN_TEST_DEV = '1'
node tests/browser/account.mjs
node tests/browser/access.mjs
```

Stop the development server when finished. Run `npm test`, `npm run typecheck` and `npm run build` separately for the repository checks.
