# AaharNest — Destructive Integration-Test Safety Implementation & Verification Report (O1-A)

**Date:** 2026-12-07
**Workspace:** `C:\Users\sahoo\antigravity\aaharnest-web`
**Branch / Base HEAD:** `staging` @ `8fb6ea7b58096c58a59f387448352bc791ebd4de` (`main` untouched at `3f8cb534f5fa145794e1336fe5582d3baab934da`)
**Status:** O1-A Code & Documentation Hardening Implemented (Atlas credentials & `.env` remain untouched pending operator cutover)

---

## 1. Files Changed / Added

| File | Role in O1-A Change |
| :--- | :--- |
| [test-db-safety.js](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/tests/helpers/test-db-safety.js) | **New** reusable fail-closed MongoDB test-target safety module (`parseMongoUriSummary`, `assertExplicitTestDbName`, `assertDistinctCredentials`, `validateTestEnvironment`, `buildValidatedTestConfig`, `verifyAuthenticatedTestConnection`, `clearTestDatabase`). |
| [mongo-live.test.js](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/tests/mongo-live.test.js) | Replaced inline URL/handle checks with `test-db-safety.js`; gates module skip/run cleanly on `validateTestEnvironment` and requires server-side `connectionStatus` proof in Test #1 and prior to `clearTestDatabase` / `runBrandPhotoImport` in Tests #2–#4. |
| [import-brand-photos.js](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/scripts/import-brand-photos.js) | Integrated `test-db-safety.js` into `--test-db` CLI (`runBrandPhotoCli`) and non-dry-run live test `runBrandPhotoImport`; tightened `assertSafeTargetDatabase` cross-env matching while preserving staging/mocked unit behavior and all 112 brand photo assets. |
| [seed-guard.test.js](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/tests/seed-guard.test.js) | Added `validateDatabaseTarget` assertions blocking `APP_ENV=test` targeting `aaharnest_staging` or `aaharnest`. |
| [test-db-safety.test.js](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/tests/test-db-safety.test.js) | **New** 14-test mocked regression suite verifying all fail-closed paths, `--test-db` importer gating, zero secret leaks, and clean startup behavior. |
| [package.json](file:///C:/Users/sahoo/antigravity/aaharnest-web/package.json) | Added `test-db-safety.js` to `lint` and `test-db-safety.test.js` to `test` and `test:unit`. |
| [.env.example](file:///C:/Users/sahoo/antigravity/aaharnest-web/.env.example) | Updated placeholder MongoDB template with three-user separation guidance, `/aaharnest_test` URI path requirement, and operational CSP/GPG key placeholders (zero real secrets). |
| [DEPLOYMENT.md](file:///C:/Users/sahoo/antigravity/aaharnest-web/DEPLOYMENT.md) | Replaced outdated Python `uvicorn` / single-user local `mongod` layout with active React + Node.js (`server.js` / `:3000`) + MongoDB Atlas three-database separation, test safety, and migration/rollback docs. |

---

## 2. Implemented Fail-Closed Guards ([test-db-safety.js](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/tests/helpers/test-db-safety.js))

1. **Dedicated `MONGO_TEST_URL` Requirement (No Fallback):**
   - `validateTestEnvironment` reads exclusively from `env.MONGO_TEST_URL`, rejects empty/whitespace/`CHANGE_ME` values, and rejects equality with `env.MONGO_URL` without echoing secret strings.
2. **Exact Database Name Enforcement (`assertExplicitTestDbName`):**
   - Uses Node's standard `URL` parser (`parseMongoUriSummary`, with canonical host-list normalization for multi-host `mongodb://` replica-set seedlists) and requires the URI path to explicitly specify `aaharnest_test`.
   - Rejects missing paths, empty `/` paths, `aaharnest_staging`, `aaharnest`, or any other database name.
3. **Shared Credential Detection (`assertDistinctCredentials`):**
   - Compares normalized hosts (default port `:27017` normalized for `mongodb://`), decoded usernames, and `authSource` between `MONGO_TEST_URL` and `MONGO_URL` (never logging usernames or passwords), failing closed whenever both share host and username or unauthenticated host access.
4. **Server-Side Authenticated Role Proof (`verifyAuthenticatedTestConnection`):**
   - Before any collection listing or `deleteMany({})`, verifies `state.connected === true`, `state.db.databaseName === "aaharnest_test"`, `state.supportsTransactions === true`, and executes `state.db.command({ connectionStatus: 1 })`.
   - Rejects missing/malformed `authInfo`, unauthenticated sessions, mismatched `authenticatedUsers`, any roles on `aaharnest_staging` / `aaharnest` / other DBs, cluster-wide roles (`atlasAdmin`, `root`, `readWriteAnyDatabase`, `dbAdminAnyDatabase`, etc.), or any role outside least-privilege `["readWrite"]` scoped exclusively to `aaharnest_test`.
5. **Ordered Destructive Execution & Zero Side-Effects on Import/Startup:**
   - `clearTestDatabase()` runs `verifyAuthenticatedTestConnection()` on every call prior to `listCollections()` and `deleteMany({})`.
   - Importing `test-db-safety.js`, `mongo-live.test.js`, or starting `server.js` / `createApp()` triggers zero destructive database actions.

---

## 3. Observed Verification Evidence

| Check | Outcome | Observed Result |
| :--- | :--- | :--- |
| `npm run lint` | **Passed** | Exit `0` across all 30 Node.js server/script/guard modules. |
| `npm run test:unit` (includes `test-db-safety.test.js`, `seed-guard.test.js`, `qa-assets.test.js`, security, checkout, CMS, P3 SEO) | **Passed** | `98/98` tests passed (`0` failed, `0` skipped, duration `322.11 s`; includes all 14 new mocked safety regression tests covering slashless `?` query URIs and importer dry-run/apply/rollback verification in `qa-assets.test.js`). |
| `node --test server/tests/mongo-live.test.js` | **Safely Skipped** | `4/4` live tests skipped pre-connect with: `NOT RUN: Safety abort: MONGO_TEST_URL appears to share the same MongoDB host and user account as MONGO_URL.` Zero DB writes occurred. |
| `git diff --check` | **Clean** | Exit `0` (zero whitespace errors or conflict markers). |

---

## 4. Remaining Limitations & Manual Operator Actions Still Required

1. **Limitation of Client-Side URI Comparison:** URL parsing can detect shared username+host credentials, but cannot by itself prove whether two *distinct* usernames were manually given overlapping Atlas permissions. For that reason, `verifyAuthenticatedTestConnection()` enforces server-side `connectionStatus: 1` privilege inspection before any destructive test action.
2. **Mocked vs. Live Execution Scope:** Unit regression tests verify fail-closed logic using mocked `MongoClient` / `db.command` handles; live execution against Atlas (`npm run test:db`) remains **disabled** until the operator creates isolated Atlas accounts and updates `.env`.
3. **Required Manual Operator Actions:** Follow [AAHARNEST_MONGODB_MIGRATION_RUNBOOK.md](file:///C:/Users/sahoo/antigravity/aaharnest-web/security/AAHARNEST_MONGODB_MIGRATION_RUNBOOK.md) to create `aaharnest_staging_app` (`readWrite@aaharnest_staging`) and `aaharnest_test_runner` (`readWrite@aaharnest_test`) in Atlas, configure `.env` (`0600`), verify cross-DB access denial, run `npm run test:db`, and retire the legacy shared credential (deferring `aaharnest_prod_app` to production cutover).
