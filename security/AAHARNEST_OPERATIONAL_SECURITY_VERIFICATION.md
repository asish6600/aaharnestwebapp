# AaharNest — Operational Security Verification Report (Post-Phase 2)

**Date:** 2026-12-07
**Branch:** `staging`
**Reviewed Commit HEAD:** `8fb6ea7b58096c58a59f387448352bc791ebd4de` (`origin/staging` synchronized)
**Phase 1 Baseline Commit:** `1b1f2ed33b7f8f070691780c904a98d401e0c67c`
**Unchanged `main` Commit:** `3f8cb534f5fa145794e1336fe5582d3baab934da`
**Verification Mode:** Strictly read-only operational assessment (zero application code edits, zero `.env` changes, zero database writes, zero secret rotation, zero live VPS/Nginx/backup modifications).

---

## Status Classification Key

- **`Verified`** — Directly observed and confirmed in repository artifacts, safe read-only runtime probes, or command output.
- **`Failed`** — Directly observed control defect or unsafe configuration that violates security requirements.
- **`Not accessible`** — Control resides on remote infrastructure (CloudPanel VPS, live Nginx, MongoDB Atlas console, remote backups) unreachable from this workstation without credentials/SSH keys.
- **`Not tested`** — Check could not be executed safely under read-only constraints or prerequisite isolation guarantees.
- **`Requires manual operator action`** — Remediation or operational verification step that must be executed by an authorized operator.

---

## 1. Executive Summary & Overall Verdict

The application codebase on `staging` (`8fb6ea7b58096c58a59f387448352bc791ebd4de`) implements the Phase 1 and Phase 2 application security controls cleanly, with a synchronized remote and zero tracked secrets. However, **staging/production infrastructure readiness cannot yet be signed off for production cutover** due to one confirmed `Failed` database least-privilege control, several configuration drift items between legacy and Node.js deployment templates, unverified external infrastructure (`Not accessible` VPS/CloudPanel/backups/Atlas allowlist), and unconfigured staging third-party/backup-encryption environment variables.

| Domain | Overall Status | Primary Finding |
| :--- | :--- | :--- |
| 1. Repository & Phase 1/2 Baseline | `Verified` | `staging` matches `origin/staging` at `8fb6ea7b...`; clean working tree; `main` untouched. |
| 2. CloudPanel / Nginx / systemd / Express Headers | `Not accessible` (Live) / `Requires manual operator action` (Templates) | No SSH private keys locally; template drift exists between Node (`:3000`) and legacy Python (`:8001`) docs, plus Admin Studio `/index.html` static CSP risk and absent `Permissions-Policy`. |
| 3. MongoDB Atlas Isolation & Least Privilege | `Failed` (Least Privilege) / `Not accessible` (UI/Allowlist) | `MONGO_URL` and `MONGO_TEST_URL` share the same Atlas cluster host and database user holding `readWrite` on **both** `aaharnest_staging` and `aaharnest_test`. |
| 4. Backup Encryption & Cron Readiness | `Not accessible` (Live) / `Requires manual operator action` (Config) | Hardened scripts verified in repo, but local `.env` lacks GPG backup encryption vars, off-site `rclone` is not automated in `aaharnest-node.crontab`, and live VPS `/var/backups/aaharnest` is unreachable. |
| 5. Secrets & Git Hygiene | `Verified` (Repo) / `Requires manual operator action` (Staging/Prod Env & Docs) | `.gitignore` and Git history contain no active `.env` leaks; local `.env` has core secrets set (`APP_ENV=staging`) while third-party/GPG keys remain unset; `.env.example` omits newer optional CSP/GPG vars. |
| 6. CSP Readiness | `Verified` (Express) / `Requires manual operator action` (Staging Browser Test) | Express `createCspMiddleware` enforces route/host-aware policies (`STOREFRONT_DIRECTIVES` / `STUDIO_DIRECTIVES`) and supports `CSP_REPORT_ONLY`; live staging browser walk-through still required. |
| 7. Integration DB Suite (`npm run test:db`) | `Not tested` | Blocked from execution because `mongo-live.test.js` wipes all 58 collections on startup and `MONGO_TEST_URL` shares credentials with `aaharnest_staging`. |
| 8. Brand Photo Importer (`qa-assets.test.js`) Timing | `Verified` | Benchmark proves single-SKU `renderDerivatives()` takes `2,434 ms` (~`272,608 ms` per 112-SKU pass), explaining the >180s timeout when Test #5 runs multiple apply/rollback cycles. |

---

## 2. Detailed Verification Findings by Step

### Step 1 — Repository & Artifact Baseline

| Control / Check | Status | Observed Evidence |
| :--- | :--- | :--- |
| Git branch & commit sync | `Verified` | `staging` and `origin/staging` both point to `8fb6ea7b58096c58a59f387448352bc791ebd4de`; `main` unchanged at `3f8cb534f5fa145794e1336fe5582d3baab934da`; clean working tree. |
| Phase 1 & Phase 2 security reports present | `Verified` | Verified Phase 1/2 remediation & test reports, `security/AAHARNEST_BACKUP_RECOVERY_NOTES.md`, `security/AAHARNEST_SECRETS_ROTATION_CHECKLIST.md`, and `security/AAHARNEST_CSP_VALIDATION_REPORT.md` exist in repo. |
| Deployment & environment templates present | `Verified` | Verified `DEPLOYMENT.md`, `deploy/nginx/cloudpanel-node-vhost.conf`, `deploy/nginx/cloudpanel-vhost-snippets.conf`, `deploy/systemd/aaharnest-node.service`, `deploy/backup/backup.sh`, `deploy/backup/restore.sh`, `deploy/cron/aaharnest-cron.sh`, `deploy/cron/aaharnest-node.crontab`, `.env.example`, and `frontend/.env.production.example`. |
| CI/CD pipeline workflows in repo | `Verified` (Absent) | `git ls-files ".github*"` returned empty; no automated CI workflow exists in repository to gate builds/tests before deploy. |

---

### Step 2 — CloudPanel, Nginx, systemd & HTTP Header Alignment

| Control / Check | Status | Observed Evidence & Gap Analysis |
| :--- | :--- | :--- |
| Live VPS SSH / CloudPanel / active Nginx runtime | `Not accessible` | Workstation has `OpenSSH` client binary, and `C:\Users\sahoo\.ssh\` contains only `known_hosts` and `known_hosts.old` (zero SSH private keys). Active VPS ports, `nginx -T`, firewall rules, and systemd status cannot be inspected remotely. |
| `systemd` service hardening (`deploy/systemd/aaharnest-node.service`) | `Verified` | Runs `/usr/bin/node /home/aaharnest/app/server.js` as unprivileged `aaharnest:aaharnest`, binds `EnvironmentFile=/home/aaharnest/app/.env`, enforces `NoNewPrivileges=true`, `PrivateTmp=true`, `ProtectSystem=full`, `ProtectHome=read-only`, `UMask=0027`. |
| Node Nginx vhost template (`deploy/nginx/cloudpanel-node-vhost.conf`) | `Verified` (With Gaps) | Proxies `/` and `/api/` to `127.0.0.1:3000`, sets `X-Forwarded-For $remote_addr;` (aligned with Express `TRUSTED_PROXY_HOPS=1` / `TRUSTED_PROXY_IPS=loopback`), blocks `/api/cron/` with `deny all`, and emits Storefront `Content-Security-Policy` on `/` and `location = /index.html`. |
| Legacy deployment snippet drift (`DEPLOYMENT.md` & `deploy/nginx/cloudpanel-vhost-snippets.conf`) | `Requires manual operator action` | Legacy templates still reference Python backend port `127.0.0.1:8001` and `X-Forwarded-For $proxy_add_x_forwarded_for` without CSP headers or `aaharnest-node.service` references. Operators must ensure CloudPanel vhosts use `cloudpanel-node-vhost.conf` (port `3000` / `3001`), not the legacy snippet. |
| Admin subdomain CSP alignment (`admin.aaharnest.com` `/index.html`) | `Requires manual operator action` | `server/security/csp.js` (`isStudioPath`) selects stricter `STUDIO_DIRECTIVES` (`frame-ancestors 'none'`, `script-src 'self'`, `connect-src 'self'`, `frame-src 'none'`) whenever `host.startsWith("admin.")` or `/studio*` / `/api/studio*` / `/api/admin*`. However, `cloudpanel-node-vhost.conf` hardcodes Storefront CSP on `location = /index.html` and server level. If CloudPanel serves `admin.aaharnest.com` with the exact same static Nginx block, Nginx-served HTML would emit Storefront CSP (allowing Razorpay/Google Ads origins & `frame-ancestors 'self'`) instead of Admin Studio CSP. `admin.aaharnest.com` should either proxy HTML to Express or carry an Admin-specific Nginx CSP header matching `STUDIO_DIRECTIVES`. |
| Express `helmet`, `CORS`, cookies, and proxy trust (`server/app.js`, `server/security/csrf.js`, `server/security/studio-auth.js`) | `Verified` | `app.disable("x-powered-by")`, `helmet({ contentSecurityPolicy: false, hsts: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false })`. `createTrustProxyFn(config.trustedProxyHops, config.trustedProxyIps)` prevents header spoofing beyond loopback hops. `cookieOptions` enforces `httpOnly`, `secure` when HTTPS or `isProd`, and `sameSite: crossOrigin ? "none" : "lax"`. Note: `Permissions-Policy` is not set by either Express or Nginx templates (`Requires manual operator action` if desired for camera/microphone/geolocation lockdown). |
| Public SEO routes (`server/routes/seo-public.js`) | `Verified` | Sets explicit `Cache-Control` (`public, max-age=300` on valid `sitemap.xml` / `ads.txt`, `no-store` when unconfigured) and `Disallow: /` in `robots.txt` whenever `!isProd`; `server/routes/index.js` sets `no-store` and `X-Robots-Tag: noindex, nofollow` on sensitive routes. |

---

### Step 3 — MongoDB Atlas Security & Environment Isolation

| Control / Check | Status | Observed Evidence & Risk Assessment |
| :--- | :--- | :--- |
| Staging `.env` DB configuration metadata (secrets masked) | `Verified` | `APP_ENV="staging"`, `DB_NAME="aaharnest_staging"`, `MONGO_URL_SET=true` (`mongodb+srv://`, empty URI path -> uses `DB_NAME`), `MONGO_TEST_URL_SET=true` (`mongodb+srv://`, URI DB path `aaharnest_test`). |
| Read-only connectivity & Replica Set check (`MONGO_TEST_URL`) | `Verified` | Non-mutating read-only `MongoClient` probe returned `connected: true, ok: 1, replicaSet: true, collectionsCount: 58`. TLS (`mongodb+srv`) and replica set transactions are active. |
| **Database User Least Privilege & Credential Separation** | **`Failed`** | **Critical Finding:** `MONGO_URL` and `MONGO_TEST_URL` share `sameHost: true` and `sameUser: true`. `db.command({ connectionStatus: 1 })` confirmed the authenticated database user holds `ROLES: [{"role":"readWrite","db":"aaharnest_staging"},{"role":"readWrite","db":"aaharnest_test"}]`. Because a single DB identity can write/drop in **both** databases, compromise or test-script misconfiguration bypasses Atlas-level credential boundaries (only mitigated in-process by `validateDatabaseTarget()` in `server/db.js`). |
| Atlas Network Allowlist, IP binding, Audit Logs & Prod Cluster isolation | `Not accessible` | Atlas UI, Cloud Manager API keys, production `aaharnest` credentials, and IP allowlist rules (`0.0.0.0/0` vs VPS egress IP) cannot be inspected locally. |

---

### Step 4 — Backup, Recovery & Cron Verification

| Control / Check | Status | Observed Evidence |
| :--- | :--- | :--- |
| Live VPS `/var/backups/aaharnest`, active cron jobs, GPG keyring, `rclone` mirror | `Not accessible` | `C:\var\backups\aaharnest` does not exist locally (`False`); `mongodump`, `mongosh`, and `gpg` binaries are not installed on the verification workstation. |
| Backup & Restore script security (`deploy/backup/backup.sh`, `deploy/backup/restore.sh`) | `Verified` | Sets `umask 077`, writes temporary `0600` `--config` YAML for `mongodump --uri=` (avoids leaking Atlas URI in `ps`), verifies `gzip -t` and `tar -tzf`, creates manifest JSON without secrets, prunes local archives older than `14` days, and never copies plaintext `.env` (supports GPG-encrypted `env.gpg` via `BACKUP_GPG_RECIPIENT` or `BACKUP_PASSPHRASE_FILE`). |
| Cron wrapper & schedule (`deploy/cron/aaharnest-cron.sh`, `deploy/cron/aaharnest-node.crontab`) | `Verified` | Uses temporary `0600` `curl -K` config file (`--fail --silent --show-error`) so `X-Cron-Secret` never appears in process arguments; schedules `payments-expire` and nightly `backup.sh`. |
| Staging `.env` backup encryption & off-site automation gap | `Requires manual operator action` | Local staging `.env` has `BACKUP_ENCRYPTION_SET=false`. Additionally, off-site `rclone` replication is documented in `DEPLOYMENT.md` / `AAHARNEST_BACKUP_RECOVERY_NOTES.md` but not wired into `aaharnest-node.crontab`. Legacy pre-Phase-1 unencrypted `backend.env` backups on VPS/off-site storage must be verified purged after encrypted backup verification. |

---

### Step 5 — Secrets & Git Hygiene

| Control / Check | Status | Observed Evidence |
| :--- | :--- | :--- |
| `.gitignore` & Git tracked files | `Verified` | `.gitignore` covers `.env`, `*.env`, `.env.*`, `.env.local`, `*.pem`, `*.key`, and `*credentials.json*`. Only template files (`.env.example`, `backend/.env.example`, `frontend/.env.production.example`) are tracked. `git log --all --oneline -- .env backend/.env frontend/.env .env.production` returned empty. |
| Legacy test credentials in archived Python tests | `Verified` (Legacy Risk) | `git grep` shows `25` legacy files under `backend/tests/` containing credential/token test strings (`AAHARNEST_SECRETS_ROTATION_CHECKLIST.md` confirms legacy Emergent secrets must be rotated prior to production cutover). |
| Staging `.env` boolean presence inventory (no secret values printed) | `Verified` | `APP_ENV=staging`, `HOST=127.0.0.1`, `PORT=3000`, `DB_NAME=aaharnest_staging`, `TRUSTED_PROXY_HOPS=1`, `MONGO_URL_SET=true`, `MONGO_TEST_URL_SET=true`, `OTP_SECRET_SET=true`, `STUDIO_SECRET_KEY_SET=true`, `WEBHOOK_CRON_SECRET_SET=true`; `RAZORPAY_SET=false`, `RESEND_SET=false`, `GOOGLE_MAPS_SET=false`, `BACKUP_ENCRYPTION_SET=false`. Note: `CSP_REPORT_ONLY`, `BACKUP_GPG_RECIPIENT`, and `BACKUP_PASSPHRASE_FILE` are supported in code/scripts but undocumented in `.env.example` (`Requires manual operator action` for future doc cleanup). |

---

### Step 6 — Content Security Policy (CSP) Operational Readiness

| Control / Check | Status | Observed Evidence |
| :--- | :--- | :--- |
| Express policy construction (`server/security/csp.js`, `server/app.js`) | `Verified` | Dynamically switches between `Content-Security-Policy` and `Content-Security-Policy-Report-Only` via `CSP_REPORT_ONLY`. Appends `upgrade-insecure-requests` when `isProd=true`. Storefront allows explicitly scoped Google/Razorpay/Unsplash origins; Admin Studio locks down `frame-ancestors 'none'`, `script-src 'self'`, `connect-src 'self'`, `frame-src 'none'`. |
| Production CSP `script-src` inline policy check | `Verified` | Both `STOREFRONT_DIRECTIVES` and `STUDIO_DIRECTIVES` omit `'unsafe-inline'` in `script-src` and set `script-src-attr 'none'`. `style-src` retains `'unsafe-inline'` for React/Tailwind/MUI runtime styles as documented. |
| Live staging browser CSP validation | `Not tested` / `Requires manual operator action` | Real Chrome DevTools verification against staging third-party scripts (Razorpay Checkout, Google Maps, Google Ads/Analytics) is specified in `security/AAHARNEST_CSP_STAGING_VALIDATION_PLAN.md`. |

---

### Step 7 — Live MongoDB Integration Test (`npm run test:db`) Readiness

| Control / Check | Status | Observed Evidence |
| :--- | :--- | :--- |
| Application-level DB guard (`server/db.js`) | `Verified` | `validateDatabaseTarget()` enforces strict `test` -> `aaharnest_test`, `staging` -> `aaharnest_staging`, and rejects `staging`/`test` DB names in `production`. |
| Safety of running `npm run test:db` (`server/tests/mongo-live.test.js`) | `Failed` / `Not tested` | `mongo-live.test.js` runs `clearTestDatabase()` across all 58 collections in `aaharnest_test`. Execution was **intentionally withheld** because `MONGO_TEST_URL` uses the **same Atlas user** that holds `readWrite` permissions on `aaharnest_staging` (`sameHost: true, sameUser: true`). |
| Remediation required before `npm run test:db` | `Requires manual operator action` | Create a dedicated Atlas DB user (e.g., `aaharnest_test_runner`) with `readWrite` scoped **exclusively** to `aaharnest_test`, update `MONGO_TEST_URL`, and split `aaharnest_staging` into its own `aaharnest_staging_app` user. |

---

### Step 8 — `qa-assets.test.js` Bulk Brand-Photo Importer Performance

| Control / Check | Status | Observed Evidence |
| :--- | :--- | :--- |
| Asset & manifest inventory (`backend/assets/brand_photos/`) | `Verified` | Confirmed `112` source photo files and `112` rows in `backend/assets/brand_photos/generated.tsv`. |
| Single-SKU derivative rendering benchmark (`server/services/image-pipeline.js`) | `Verified` | Direct non-destructive read-only call to `renderDerivatives({ sourceBuf, storageRoot: tmp, recId: "bench01", version: 1 })` took **`2,434 ms`** for a single SKU (returning 3 top-level result keys covering 8 sequential image outputs including CPU-intensive AVIF + read-back verification). |
| Projected multi-pass test runtime (`server/tests/qa-assets.test.js` Test #5) | `Verified` | Projecting `112 × 2,434 ms` equals **`272,608 ms` (~4.5 minutes)** for a single full `runBrandPhotoImport({ mode: "apply" })` pass. Test #5 (`"P0 brand photo importer populates 112 SKUs..."`) performs a `dry-run`, full `apply`, HTTP assertions, idempotent `apply` reuse check, `rollback`, and second `apply`, explaining why Windows runs exceed a `180 s` runner timeout without indicating an asset defect. Allow a `420 s–600 s` timeout (or isolate Test #5) when executing `qa-assets.test.js` in CI/staging verification. |

---

## 3. Summary of Blocking Items Before Production Cutover

1. **Atlas Database User Segregation (`Failed`):** Provision separate least-privilege Atlas DB users scoped to a single database each (`aaharnest_prod`, `aaharnest_staging`, `aaharnest_test`).
2. **CloudPanel / Nginx Host Verification (`Not accessible` / `Requires manual operator action`):** Audit active `nginx -T` on VPS to confirm Node port (`3000`/`3001`), `X-Forwarded-For $remote_addr`, `/api/cron/` `deny all`, and Admin Studio `STUDIO_DIRECTIVES` parity for `admin.aaharnest.com`.
3. **Encrypted Backup + Off-Site Verification (`Requires manual operator action`):** Configure `BACKUP_GPG_RECIPIENT` or `BACKUP_PASSPHRASE_FILE` (`0600`), schedule `rclone` off-site mirror, execute a staging `restore.sh` drill, and purge legacy plaintext `.env` backups.
4. **Live Secret Rotation & Staging Integration Config (`Requires manual operator action`):** Execute `security/AAHARNEST_PRODUCTION_SECRET_ROTATION_PLAN.md` and run `security/AAHARNEST_CSP_STAGING_VALIDATION_PLAN.md` in staging before go-live.
