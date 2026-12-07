# AaharNest — MongoDB Credential Migration & Verification Runbook (O1)

**Date:** 2026-12-07
**Baseline:** `staging` @ `8fb6ea7b58096c58a59f387448352bc791ebd4de`
**Status:** `Requires manual operator action` (Ready for review; do **not** execute Atlas/production changes without explicit authorization).

> **Zero-Secret Hygiene Rule:** Never store passwords in Git, chat, tickets, or shell command arguments (`ps` / bash history). Generate strong random passwords locally in a password manager / `openssl rand -base64 36 | tr -dc 'A-Za-z0-9' | head -c 36` and paste/write directly into Atlas UI and `0600` `.env` files.

---

## 1. Migration Scope & Sequencing Constraints

- **In Scope After Review Approval:**
  - Dedicated `aaharnest_staging_app` user (`readWrite@aaharnest_staging` ONLY).
  - Dedicated `aaharnest_test_runner` user (`readWrite@aaharnest_test` ONLY).
  - Controlled update of staging `.env` (`MONGO_URL` + `MONGO_TEST_URL`), verification of cross-DB denial, live `npm run test:db` execution, and retirement of the old shared user.
- **Deferred Until Production Cutover Approval:**
  - Provisioning/updating `aaharnest_prod_app` (`readWrite@aaharnest` ONLY) and touching any production database or production `.env`.

---

## 2. Phase 1 — Create Dedicated Atlas Database Users

Following [AAHARNEST_MONGODB_USER_SEPARATION_PLAN.md](file:///C:/Users/sahoo/antigravity/aaharnest-web/security/AAHARNEST_MONGODB_USER_SEPARATION_PLAN.md) Section 4:

1. Create **`aaharnest_staging_app`** in Atlas Database Access:
   - Role: Specific Privilege -> `readWrite` on database `aaharnest_staging`.
   - Password: unique >= 32 chars (alphanumeric recommended to avoid URL-encoding errors).
2. Create **`aaharnest_test_runner`** in Atlas Database Access:
   - Role: Specific Privilege -> `readWrite` on database `aaharnest_test`.
   - Password: distinct unique >= 32 chars.
3. *(Future Production Cutover Only)* Create **`aaharnest_prod_app`**:
   - Role: Specific Privilege -> `readWrite` on database `aaharnest` (note: keep `MONGO_TEST_URL=` blank on production VPS).
4. Wait ~60 seconds for Atlas cluster user propagation. **Do NOT delete the old shared user yet.**

---

## 3. Phase 2 — Controlled Credential Update (Staging & Dev `.env`)

1. Ensure staging `.env` has `0600` permissions (`stat -c "%a %U:%G" .env` on Linux VPS) and preserve a secure encrypted snapshot/backup of the existing `.env` in your operator vault before editing (so emergency rollback takes < 60 seconds).
2. Update `MONGO_URL` and `MONGO_TEST_URL` in staging/dev `.env` with explicit database paths in the URI:
   - `APP_ENV=staging`
   - `DB_NAME=aaharnest_staging`
   - `MONGO_URL=mongodb+srv://aaharnest_staging_app:<STAGING_PW>@<ATLAS_CLUSTER_HOST>/aaharnest_staging?retryWrites=true&w=majority&authSource=admin`
   - `MONGO_TEST_URL=mongodb+srv://aaharnest_test_runner:<TEST_PW>@<ATLAS_CLUSTER_HOST>/aaharnest_test?retryWrites=true&w=majority&authSource=admin`
   *(On production VPS later: omit/empty `MONGO_TEST_URL=` completely.)*
3. Confirm `.env` contains zero accidental whitespace, `#` inline comments in URLs, or `CHANGE_ME` placeholders.

---

## 4. Phase 3 — Read-Only Privilege & Cross-DB Denial Verification (Before Any Write Test)

Run a **100% read-only** Node verification script (never logging URIs/secrets) checking both `MONGO_URL` and `MONGO_TEST_URL`:

1. **Intended Database Access + `connectionStatus` Audit:**
   - Connect using `MONGO_URL` -> run `db.command({ connectionStatus: 1 })` + `db.command({ ping: 1 })` + `db.listCollections({}, { nameOnly: true }).toArray()`:
     - Must show `authenticatedUsers: [{ user: "aaharnest_staging_app", db: "admin" }]`.
     - Must show `authenticatedUserRoles` containing **ONLY** `{ role: "readWrite", db: "aaharnest_staging" }`.
   - Connect using `MONGO_TEST_URL` -> run `db.command({ connectionStatus: 1 })` + `db.command({ hello: 1 })`:
     - Must show `authenticatedUsers: [{ user: "aaharnest_test_runner", db: "admin" }]`.
     - Must show `authenticatedUserRoles` containing **ONLY** `{ role: "readWrite", db: "aaharnest_test" }`.
     - Must show replica set active (`setName` populated).

2. **Cross-Database Access Denial Verification (`Notauthorized` / Code `13`):**
   - Using `aaharnest_test_runner` (`MONGO_TEST_URL`):
     - Attempt a benign read (`client.db("aaharnest_staging").collection("products").findOne({}, { projection: { _id: 1 } })`) -> **MUST FAIL** with MongoDB `MongoServerError` (`Unauthorized` / `not authorized on aaharnest_staging`).
     - Attempt a benign read on `client.db("aaharnest").collection("products").findOne({}, { projection: { _id: 1 } })` -> **MUST FAIL** (`not authorized on aaharnest`).
     - Attempt a test write + delete on a disposable probe doc in `client.db("aaharnest_test").collection("cron_runs")` (or verify via Atlas privilege + `test:db`) ONLY after cross-DB reads fail.
   - Using `aaharnest_staging_app` (`MONGO_URL`):
     - Attempt a benign read on `client.db("aaharnest_test").collection("products").findOne({}, { projection: { _id: 1 } })` -> **MUST FAIL** (`not authorized on aaharnest_test`).
     - Attempt a benign read on `client.db("aaharnest").collection("products").findOne({}, { projection: { _id: 1 } })` -> **MUST FAIL** (`not authorized on aaharnest`).

3. **Staging Application Health Verification:**
   - Restart staging Express process (`sudo systemctl restart aaharnest-node` if on VPS).
   - Check `GET /api/health` -> confirms `db: "aaharnest_staging"`, `connected: true`, `supportsTransactions: true`, zero errors in `journalctl -u aaharnest-node`.

---

## 5. Phase 4 — Authorize & Execute `npm run test:db`

Only after Phases 2 & 3 succeed AND with O1-A fail-closed protection active (`server/tests/helpers/test-db-safety.js` already integrated into `mongo-live.test.js` and `import-brand-photos.js --test-db`):
1. Run `npm run test:db` (`node --test server/tests/mongo-live.test.js`).
   - Pre-flight automatically verifies `MONGO_TEST_URL` points exclusively to `/aaharnest_test` with an isolated user (different from `MONGO_URL`) and checks `connectionStatus: 1` for `readWrite@aaharnest_test` only before `clearTestDatabase()` deletes any collection.
   - Note: Test #4 (`import-brand-photos` over 112 SKUs) encodes WebP/AVIF derivatives; allow `>= 420s` execution budget.
2. Confirm staging `aaharnest_staging` collection document counts remain completely untouched before and after `npm run test:db`.

---

## 6. Phase 5 — Retire Legacy Shared Credential

Only after Phases 3 & 4 pass with zero errors and any automated/local tools referencing the old credential have been updated:
1. Open MongoDB Atlas **Database Access**.
2. Locate the old shared Atlas database user.
3. Click **Delete** and confirm removal.
4. Re-check `GET /api/health` on staging and verify normal storefront/API traffic succeeds cleanly.

---

## 7. Emergency Rollback Procedure (If Staging App Connectivity Fails)

If `aaharnest_staging_app` fails to connect during Phase 3 (before Phase 5 deletion):
1. Do **not** grant broader permissions (`readWriteAnyDatabase` / multi-DB roles) to fix a typo.
2. Restore the encrypted pre-migration `MONGO_URL` value from the operator vault backup into `.env` (`0600`), restart `aaharnest-node`, and confirm `/api/health` recovers immediately.
3. Diagnose root cause safely (URL-encoding of special characters in password, `authSource=admin` mismatch, Atlas propagation delay, or cluster IP allowlist restriction), fix in `aaharnest_staging_app`, re-test via Phase 3, and only then re-attempt cutover.
4. Keep `MONGO_TEST_URL` cleared or blocked from `npm run test:db` whenever staging is temporarily using the legacy shared user.
