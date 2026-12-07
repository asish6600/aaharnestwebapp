# AaharNest — MongoDB Least-Privilege User Separation Plan (O1)

**Date:** 2026-12-07
**Workspace:** `C:\Users\sahoo\antigravity\aaharnest-web`
**Branch / HEAD:** `staging` @ `8fb6ea7b58096c58a59f387448352bc791ebd4de` (`origin/staging` synced; `main` unchanged at `3f8cb534f5fa145794e1336fe5582d3baab934da`)
**Mode:** Read-only architecture review & plan (zero code changes, zero `.env` changes, zero Atlas user mutations, zero DB writes).

---

## 1. Current Risk Summary

Prior operational verification established two facts (inspected without modifying data or printing secrets):
1. `MONGO_URL` (`DB_NAME=aaharnest_staging`) and `MONGO_TEST_URL` (`aaharnest_test`) point to the same MongoDB Atlas cluster host and authenticate as the **exact same Atlas database user**.
2. `db.command({ connectionStatus: 1 })` confirmed that single user holds:
   - `readWrite` on `aaharnest_staging`
   - `readWrite` on `aaharnest_test`

Because `server/tests/mongo-live.test.js` invokes `clearTestDatabase()` (`deleteMany({})` across all `58` collections in `COLLECTIONS`), sharing a single credential with `readWrite` on `aaharnest_staging` means any misconfigured connection string, client-db mismatch, or credential leak compromises staging customer/order/catalog data.

---

## 2. Target Identity & Role Architecture

Each runtime environment **must** authenticate with a distinct Atlas database identity constrained strictly to its single target database:

| Environment | Identity Name | Auth Source | Target Database | Permitted Atlas Role(s) | Forbidden Roles / Scopes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Production App** | `aaharnest_prod_app` | `admin` (Atlas SCRAM-SHA-256) | `aaharnest` (or configured prod `DB_NAME`) | `readWrite` on `aaharnest` ONLY | `readWriteAnyDatabase`, `dbAdminAnyDatabase`, `atlasAdmin`, `root`, any role on `aaharnest_staging` or `aaharnest_test` |
| **Staging App** | `aaharnest_staging_app` | `admin` (Atlas SCRAM-SHA-256) | `aaharnest_staging` | `readWrite` on `aaharnest_staging` ONLY | Any role on `aaharnest` (prod), `aaharnest_test`, or cluster-wide `*` |
| **Integration Test Runner** | `aaharnest_test_runner` | `admin` (Atlas SCRAM-SHA-256) | `aaharnest_test` | `readWrite` on `aaharnest_test` ONLY | Any role on `aaharnest_staging`, `aaharnest` (prod), or cluster-wide `*` |

### Why `readWrite` on the Single Database Suffices (No `atlasAdmin` / `dbAdminAnyDatabase` Needed)

Verified against `server/db.js`:
- `ensureCollectionsAndIndexes(db)` (`L176-192`) executes `listCollections`, `createCollection`, and `createIndex` within the single target database.
- Runtime queries, ACID transactions (`client.startSession()`), `mongodump --db="<target>"` backups (`deploy/backup/backup.sh`), `seed.js`, and `import-brand-photos.js` operate exclusively within that single database.
- `detectReplicaSetTransactions(db)` (`L194-201`) uses `{ hello: 1 }`, which requires no cluster admin privileges.

---

## 3. Transport, Authentication & Network Controls

1. **Authentication:** Use Atlas `SCRAM-SHA-256` with unique, independently generated >= 32-character alphanumeric passwords per identity (avoid unescaped URI-reserved characters `@ : / ? # %` or URL-encode properly).
2. **TLS:** Use `mongodb+srv://` (Atlas enforces TLS 1.2+ by default) and retain `?retryWrites=true&w=majority&authSource=admin` (or explicit cluster query params). Never add `tlsInsecure=true` or `tlsAllowInvalidCertificates=true`.
3. **Network Access (IP Allowlist):** Restrict Atlas Project Network Access strictly to the staging/production VPS outbound IP(s) and designated CI/operator CIDR blocks. Remove any temporary `0.0.0.0/0` rules before production cutover.

---

## 4. MongoDB Atlas UI Creation Procedure (Operator Manual Steps — Future Execution)

> **Important:** Production user creation/cutover (`aaharnest_prod_app`) is reserved for production deployment approval. Do not execute until explicitly authorized.

For each approved identity (`aaharnest_staging_app`, `aaharnest_test_runner`, and later `aaharnest_prod_app`):

1. Sign in to **MongoDB Atlas** -> select the target **Project** -> navigate to **Security -> Database Access**.
2. Click **+ Add New Database User**.
3. **Authentication Method:** Select **Password** (`SCRAM-SHA-256`).
4. **Password Authentication:**
   - Enter the exact username (`aaharnest_staging_app`, `aaharnest_test_runner`, or `aaharnest_prod_app`).
   - Generate/enter a unique >= 32-character password directly into your secret vault (never paste into shell history or chat).
5. **Database User Privileges -> Built-in Role / Specific Privileges:**
   - Do **not** select *Atlas admin* or *Read and write to any database*.
   - Under **Specific Privileges** -> click **Add Specific Privilege**:
     - Select Role: **`readWrite`**
     - Database:
       - For `aaharnest_prod_app`: enter **`aaharnest`** (leave Collection blank so all collections in that single DB are covered).
       - For `aaharnest_staging_app`: enter **`aaharnest_staging`**.
       - For `aaharnest_test_runner`: enter **`aaharnest_test`**.
6. *(Optional Defense-in-Depth)* **Restrict Access to Specific Clusters:** Bind each user strictly to the target cluster (and if production uses a separate cluster/project later, isolate completely).
7. Click **Add User** and wait for Atlas cluster propagation (~30–60 seconds).

---

## 5. Application Configuration Review & Ownership Mapping

Reviewed files:
- [server/config/env.js](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/config/env.js)
- [server/db.js](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/db.js)
- [.env.example](file:///C:/Users/sahoo/antigravity/aaharnest-web/.env.example)
- [frontend/.env.production.example](file:///C:/Users/sahoo/antigravity/aaharnest-web/frontend/.env.production.example) *(Note: no root `.env.production.example` exists; backend production uses root `.env` derived from `.env.example`)*
- [server/tests/mongo-live.test.js](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/tests/mongo-live.test.js)
- [package.json](file:///C:/Users/sahoo/antigravity/aaharnest-web/package.json)
- [DEPLOYMENT.md](file:///C:/Users/sahoo/antigravity/aaharnest-web/DEPLOYMENT.md)

### Variable Ownership Matrix (Zero Credentials Displayed)

| Config File / Env Var | Owner | Intended Value / URI DB Path | Runtime / Script Consumers |
| :--- | :--- | :--- | :--- |
| Root `.env` -> `APP_ENV` | Server Ops | `staging` or `production` (never `test` on VPS) | `loadConfig()`, `validateDatabaseTarget()`, `seed.js` |
| Root `.env` -> `DB_NAME` | Server Ops | `aaharnest_staging` (staging) / `aaharnest` (prod) | `loadConfig()`, `connectMongo()` |
| Root `.env` -> `MONGO_URL` | Server Ops | URI for `aaharnest_staging_app` (`/aaharnest_staging`) OR `aaharnest_prod_app` (`/aaharnest`) | `server.js`, `seed.js`, `provision-super-admin.js`, `import-brand-photos.js`, `backup.sh` |
| Root `.env` -> `MONGO_TEST_URL` | Dev / QA / CI | URI for `aaharnest_test_runner` (`/aaharnest_test`); **must be empty on production VPS** | `npm run test:db` (`mongo-live.test.js`), `import-brand-photos.js --test-db` |
| `frontend/.env.production.example` | Frontend Build | Public `REACT_APP_*` URLs & `GENERATE_SOURCEMAP=false` **only** | `yarn --cwd frontend build` (zero MongoDB vars permitted) |

### Configuration & Documentation Updates Applied in O1-A (Zero Secrets Altered)

1. **`server/tests/helpers/test-db-safety.js` (Implemented):** Enforces `MONGO_TEST_URL` (no `MONGO_URL` fallback), explicit `/aaharnest_test` URI path, normalized host+username separation check via the standard `URL` parser, and post-connect `connectionStatus: 1` role verification (`readWrite@aaharnest_test` only).
2. **`server/tests/mongo-live.test.js` & `server/scripts/import-brand-photos.js` (Updated):** Unified around `test-db-safety.js`; `--test-db` requires validated test credentials + `connectionStatus` proof prior to running dry-run/apply/rollback, while preserving non-test staging importer behavior and all 112 brand photo assets.
3. **`server/tests/test-db-safety.test.js` & `server/tests/seed-guard.test.js` (Updated):** Added 14 mocked guard regression tests and extra `validateDatabaseTarget` cross-environment checks (`npm run test:unit`: `98/98` passing).
4. **`.env.example` & `DEPLOYMENT.md` (Updated):** Aligned deployment documentation with React + Node.js (`server.js`, port `3000`, `aaharnest-node.service`, `cloudpanel-node-vhost.conf`) + three-user MongoDB Atlas separation; `.env.example` remains placeholder-only (`CHANGE_ME_*`).
5. **No root `.env.production.example` created:** Preserved actual repository architecture where `frontend/.env.production.example` holds public frontend build flags and backend runtime `.env` derives from root `.env.example`.

---

## 6. Operator Action Pending Separate Approval

All code-level test-target protections are implemented and verified without modifying `.env` or live Atlas settings. Remaining manual operator steps:
- **Credential Provisioning & Staging/Test Migration:** Follow [AAHARNEST_MONGODB_MIGRATION_RUNBOOK.md](file:///C:/Users/sahoo/antigravity/aaharnest-web/security/AAHARNEST_MONGODB_MIGRATION_RUNBOOK.md) to create `aaharnest_staging_app` and `aaharnest_test_runner` in Atlas, update `.env`, verify cross-DB access denial, and run `npm run test:db`.
- **Production Identity (`aaharnest_prod_app`):** Reserved solely for production cutover approval.
