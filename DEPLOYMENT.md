# AaharNest: Deploying on a VPS with CloudPanel (React + Node.js + Express + MongoDB)

The active production and staging architecture runs **React 19 (built static bundle) + Node.js / Express (`server.js`) + MongoDB Atlas Replica Set** on a self-hosted VPS behind CloudPanel Nginx. There is no Emergent runtime and the legacy Python `backend/` tree is archived only for historical migration reference.

```
                     ┌──────────── CloudPanel Nginx (TLS, Let's Encrypt) ────────────┐
https://aaharnest.com       ─┤ proxy + SSR HTML/API → 127.0.0.1:3000                 │
https://admin.aaharnest.com ─┤ Admin Studio (STUDIO CSP) + /api/ → 127.0.0.1:3000    │
https://api.aaharnest.com   ─┤ reverse proxy → 127.0.0.1:3000 (webhooks, health)     │
                     └───────────────────────────────────────────────────────────────┘
node server.js (systemd: aaharnest-node)
  ├── MongoDB Atlas Replica Set (mongodb+srv://, TLS, least-privilege per-DB user)
  ├── /var/lib/aaharnest/storage   (uploads, derivatives, private docs)
  ├── backend/assets/media & brand_photos (vendored catalogue assets)
  └── frontend/build               (CRACO React bundle served via Express SSR / Nginx)
cron (/etc/cron.d/aaharnest via aaharnest-cron.sh) → POST 127.0.0.1:3000/api/cron/*
```

**Why `/api` stays first-party behind Nginx:** the browser talks only to its own origin. That keeps:
- Session cookies (`an_session`, `an_csrf`, `an_studio`) first-party with `HttpOnly`/`Secure` attributes.
- Relative media paths (`/api/files/...`, `/api/media/...`) and `/sitemap.xml` functioning without cross-origin friction.
- Admin Studio routes (`admin.*` / `/studio*` / `/api/studio*`) isolated under strict `STUDIO_DIRECTIVES` CSP (`frame-ancestors 'none'`, `script-src 'self'`).

---

## 1. Server preparation (once, as root)

```bash
apt update && apt upgrade -y
apt install -y git curl unzip gnupg rsync build-essential fonts-freefont-ttf
# Node.js 20+ LTS and Yarn (also required for native Sharp & Argon2 addons)
curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt install -y nodejs && npm i -g yarn
adduser --disabled-password --gecos "" aaharnest
mkdir -p /var/lib/aaharnest/storage /var/log/aaharnest /var/backups/aaharnest /etc/aaharnest
chown -R aaharnest:aaharnest /var/lib/aaharnest /var/log/aaharnest /var/backups/aaharnest
chmod 750 /var/lib/aaharnest /var/lib/aaharnest/storage /var/backups/aaharnest
chmod 700 /etc/aaharnest
```

---

## 2. MongoDB Atlas Least-Privilege Separation & Test Safety

AaharNest requires **strict three-database isolation** on a MongoDB Atlas Replica Set (`mongodb+srv://`, TLS enforced, `retryWrites=true&w=majority`, replica set required for atomic checkout/refund ACID transactions).

### Dedicated Databases & Identities (Never Share Users Across Databases)

| Environment | Database Name | Atlas User Identity | Required Atlas Role (Specific Privilege) | `MONGO_TEST_URL` Setting |
| :--- | :--- | :--- | :--- | :--- |
| **Production** | `aaharnest` | `aaharnest_prod_app` | `readWrite` on `aaharnest` **ONLY** | Must remain **empty / unset** on production VPS |
| **Staging** | `aaharnest_staging` | `aaharnest_staging_app` | `readWrite` on `aaharnest_staging` **ONLY** | Empty on staging VPS (only set in isolated dev/CI runner) |
| **Integration Tests** | `aaharnest_test` | `aaharnest_test_runner` | `readWrite` on `aaharnest_test` **ONLY** | Dedicated URI with explicit `/aaharnest_test` path |

Never grant `atlasAdmin`, `root`, `readWriteAnyDatabase`, `dbAdminAnyDatabase`, or multi-database privileges to any runtime or test user.

### Exact Environment-Variable Ownership (No Root `.env.production.example`)

- **Backend & Server Runtime (root `.env`, copied from `.env.example`, mode `0600`):**
  - `APP_ENV`: `"production"` (prod VPS), `"staging"` (staging VPS), or `"test"` (test runner only).
  - `DB_NAME`: matches the single target database (`aaharnest`, `aaharnest_staging`, or `aaharnest_test`).
  - `MONGO_URL`: application runtime connection string using `aaharnest_prod_app` or `aaharnest_staging_app`.
  - `MONGO_TEST_URL`: test-runner-only connection string using `aaharnest_test_runner` and explicitly containing `/aaharnest_test` in the URI path. Leave unset on production servers.
- **Frontend Build (`frontend/.env.production`, copied from `frontend/.env.production.example`):**
  - Contains **only** public `REACT_APP_*` URLs and `GENERATE_SOURCEMAP=false`. Never place MongoDB URIs or secrets in `frontend/.env.production`.

### Manual Atlas Provisioning Procedure

1. Open **MongoDB Atlas -> Project -> Security -> Database Access -> + Add New Database User**.
2. Choose **Password (`SCRAM-SHA-256`)** and generate a unique >= 32-character alphanumeric password per user directly into your password vault.
3. Under **Specific Privileges -> Add Specific Privilege**, assign **`readWrite`** scoped **only** to that identity's single database (`aaharnest`, `aaharnest_staging`, or `aaharnest_test`).
4. Under **Network Access**, allowlist only your VPS static outbound IP(s) and approved operator CIDRs (no `0.0.0.0/0` in production).

### Safe Credential Migration & Rollback Summary

Follow [security/AAHARNEST_MONGODB_MIGRATION_RUNBOOK.md](security/AAHARNEST_MONGODB_MIGRATION_RUNBOOK.md):
1. Create `aaharnest_staging_app` and `aaharnest_test_runner` first **without** deleting the prior credential.
2. Preserve an encrypted vault copy of the previous `.env` (`0600`), update `MONGO_URL` / `MONGO_TEST_URL`, and verify via read-only `connectionStatus: 1` that each identity sees only its own database and receives `Unauthorized` on cross-database reads.
3. Authorize `npm run test:db`, confirm staging collection counts remain untouched, and only then delete any legacy shared Atlas user.
4. **Rollback:** If staging connectivity fails prior to deleting the old user, restore the backed-up `MONGO_URL` in `.env` (`0600`), restart `aaharnest-node`, clear/disable `MONGO_TEST_URL`, and diagnose before retrying.

### Destructive Test Safety Requirements

Live database tests ([server/tests/mongo-live.test.js](server/tests/mongo-live.test.js)) and `npm run studio:import-brand-photos -- --test-db` invoke `clearTestDatabase()` / bulk writes governed by [server/tests/helpers/test-db-safety.js](server/tests/helpers/test-db-safety.js):
- Requires `MONGO_TEST_URL` explicitly; **never falls back to `MONGO_URL`**.
- Requires `/aaharnest_test` explicitly in `MONGO_TEST_URL` URI path and rejects `aaharnest_staging`, `aaharnest`, empty paths, or shared host+username credentials.
- Executes `db.command({ connectionStatus: 1 })` after connecting and refuses any write/delete unless MongoDB confirms an authenticated user holding `readWrite` **exclusively** on `aaharnest_test`.

---

## 3. Application Setup & `systemd` Service

```bash
su - aaharnest
git clone <private-repo-url> ~/app && cd ~/app
npm ci --omit=dev
yarn --cwd frontend install --frozen-lockfile
cp frontend/.env.production.example frontend/.env.production
yarn --cwd frontend build
cp .env.example .env && chmod 600 .env   # fill placeholders securely; never commit .env
npm run lint
```

Install and start the Node.js systemd unit (as root):
```bash
cp /home/aaharnest/app/deploy/systemd/aaharnest-node.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now aaharnest-node
curl -s http://127.0.0.1:3000/api/health
```

`/api/health` reports MongoDB connectivity, replica-set support, database name, environment, and integration flags as booleans only — never secrets. Logs: `journalctl -u aaharnest-node -f`.
Keep a **single** Node process (unless queueing is moved out-of-process later). `.env` and storage remain outside any public web root.

---

## 4. CloudPanel Sites, Nginx & SSL

Use [deploy/nginx/cloudpanel-node-vhost.conf](deploy/nginx/cloudpanel-node-vhost.conf) (upstream `127.0.0.1:3000`, `X-Forwarded-For $remote_addr`, `/api/cron/` `deny all`) rather than the archived `deploy/nginx/cloudpanel-vhost-snippets.conf` Python port-`8001` snippet.

| Site | CloudPanel Configuration | Security Notes |
| :--- | :--- | :--- |
| `aaharnest.com` (+ `www`) | Reverse proxy / Node static template -> `http://127.0.0.1:3000` | Proxy `/` and `/index.html` through Express SSR for dynamic JSON-LD & CSP, or ensure static block matches `STOREFRONT_DIRECTIVES`. |
| `admin.aaharnest.com` | Dedicated vhost -> `http://127.0.0.1:3000` | Must emit `STUDIO_DIRECTIVES` (`frame-ancestors 'none'`, `script-src 'self'`) — do **not** reuse Storefront CSP on Admin HTML. |
| `api.aaharnest.com` | Reverse proxy -> `http://127.0.0.1:3000` | `location ^~ /api/cron/ { deny all; return 403; }` |

DNS uses `A` (and optional `AAAA`) records for `@`, `www`, `admin`, and `api`. Enable **Let's Encrypt** SSL/TLS in CloudPanel (`Secure` cookies require HTTPS).
Firewall (CloudPanel -> Security): permit only ports `22`, `80`, `443`, and `8443` (restrict `22`/`8443` by IP). Keep Node (`3000`) bound to `127.0.0.1` and closed publicly.

---

## 5. Scheduled Jobs (`deploy/cron/aaharnest-node.crontab`)

```bash
chmod +x /home/aaharnest/app/deploy/cron/aaharnest-cron.sh /home/aaharnest/app/deploy/backup/*.sh
cp /home/aaharnest/app/deploy/cron/aaharnest-node.crontab /etc/cron.d/aaharnest && chmod 644 /etc/cron.d/aaharnest
```

`aaharnest-cron.sh` writes a temporary `0600` `curl -K` config file so `WEBHOOK_CRON_SECRET` is never exposed in process arguments (`ps`), and triggers `/api/cron/payments-expire` plus nightly [deploy/backup/backup.sh](deploy/backup/backup.sh).

---

## 6. Email, AI & Branded Product Photography

- **Resend (`EMAIL_PROVIDER=resend`):** Verify sending domain SPF/DKIM, set `RESEND_API_KEY`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME`, `EMAIL_REPLY_TO`, `SUPPORT_TICKET_EMAIL`, `INVOICE_ADMIN_EMAILS`, and restart `aaharnest-node`. Missing config returns explicit HTTP `503` on OTP send rather than silently skipping.
- **Google Maps / Gemini / Cloudflare / Perplexity:** Configure backend keys in root `.env`; keep `GOOGLE_MAPS_BROWSER_KEY` restricted by HTTP referrer in Google Cloud.
- **Branded Product Photography (112 SKUs in `backend/assets/brand_photos/`):**
  ```bash
  npm run studio:import-brand-photos -- --dry-run            # validates staging assets read-only
  npm run studio:import-brand-photos -- --apply              # idempotent staging publish + backups
  npm run studio:import-brand-photos -- --test-db --dry-run  # requires isolated MONGO_TEST_URL
  ```

---

## 7. File Storage, Backups & Recovery

- **Storage (`STORAGE_BACKEND=local`):** Stored under `/var/lib/aaharnest/storage` (`aaharnest:aaharnest`, `750`), backed up nightly.
- **Encrypted Backups ([deploy/backup/backup.sh](deploy/backup/backup.sh)):** Sets `umask 077`, passes MongoDB URI via temporary `0600` `--config` YAML, verifies `gzip -t` and `tar -tzf`, retains 14 days locally, and **never** writes plaintext `.env` copies. Configure `BACKUP_PASSPHRASE_FILE` (e.g., `/etc/aaharnest/backup.passphrase`, mode `0400`/`0600`) or `BACKUP_GPG_RECIPIENT` to emit `env.gpg`. Sync `/var/backups/aaharnest` off-site (`rclone sync`) and purge any legacy unencrypted `backend.env` snapshots.
- **Restore ([deploy/backup/restore.sh](deploy/backup/restore.sh)):** Verifies archive integrity before `mongorestore` without `--drop`; decrypt `env.gpg` manually only on the target host (`chmod 600`). Test a staging restore quarterly.

---

## 8. Pre-Release Security & Operational Verification Checklist

- [ ] `.env` is `chmod 600` owned by `aaharnest`, never committed (only `*.example` tracked).
- [ ] All legacy Emergent/dev/shared credentials rotated (`MONGO_URL`, `OTP_SECRET`, `STUDIO_SECRET_KEY`, `WEBHOOK_CRON_SECRET`, Razorpay, Resend, Maps, Super Admin password + TOTP MFA).
- [ ] Atlas users strictly separated (`aaharnest_prod_app`, `aaharnest_staging_app`, `aaharnest_test_runner`) with `MONGO_TEST_URL=` unset on production VPS.
- [ ] `APP_ENV=production`, `SEED_ON_STARTUP=false`, `CSP_REPORT_ONLY=false` (after completing [security/AAHARNEST_CSP_STAGING_VALIDATION_PLAN.md](security/AAHARNEST_CSP_STAGING_VALIDATION_PLAN.md)), `GENERATE_SOURCEMAP=false`.
- [ ] `TRUSTED_PROXY_HOPS=1` and `TRUSTED_PROXY_IPS=loopback` matching Nginx `X-Forwarded-For $remote_addr;`.
- [ ] Nginx blocks dotfiles, `.env`, `.map`, backups, and `/api/cron/`.
- [ ] Run verification before deploy:
  ```bash
  npm run lint
  npm run test:unit
  # Run test:db ONLY against isolated aaharnest_test_runner (allow >= 420s timeout):
  npm run test:db
  curl -s https://api.aaharnest.com/api/health
  ```
