# AaharNest — Production Secret Rotation & Cutover Plan

**Baseline Commit:** `8fb6ea7b58096c58a59f387448352bc791ebd4de` (`staging`)
**Reference Docs:** `security/AAHARNEST_SECRETS_ROTATION_CHECKLIST.md`, `security/AAHARNEST_BACKUP_RECOVERY_NOTES.md`, `DEPLOYMENT.md`, `.env.example`
**Current Status:** `Requires manual operator action` (No live secrets inspected, printed, or rotated during read-only assessment).

---

## 1. Rotation Trigger & Scope

This runbook addresses three operational drivers identified during verification:
1. **Confirmed Least-Privilege Failure (`DB-01`):** Staging `.env` (`MONGO_URL` and `MONGO_TEST_URL`) currently shares a single MongoDB Atlas cluster host and database user holding `readWrite` permissions across both `aaharnest_staging` and `aaharnest_test`.
2. **Legacy Exposure Risk:** Pre-Phase-1 documentation (`AAHARNEST_SECRETS_ROTATION_CHECKLIST.md`, `DEPLOYMENT.md`) and legacy test artifacts in `backend/tests/` indicate prior Emergent development secrets and legacy unencrypted `backend.env` backups must be retired prior to production cutover.
3. **Unconfigured Third-Party & Backup Encryption Keys:** Local staging `.env` currently has `RAZORPAY`, `RESEND`, `GOOGLE_MAPS`, and `BACKUP_ENCRYPTION` (`BACKUP_GPG_RECIPIENT` / `BACKUP_PASSPHRASE_FILE`) unset.

> **Operator Rule:** Never commit `.env` values, paste credentials into chat/tickets, or pass secrets via CLI flags visible in `ps`. Write secrets directly to `0600` files on the target host (`aaharnest:aaharnest`).

---

## 2. Ordered Secret Inventory & Generation Standards

| Env Variable | Purpose | Minimum Entropy / Source | Session / Service Impact When Rotated |
| :--- | :--- | :--- | :--- |
| `MONGO_URL` (Prod / Staging) | Primary Atlas SRV connection string | Atlas **distinct user per DB** (`>= 32` random alphanumeric chars, no shell-unsafe unescaped chars) | Brief reconnect on systemd restart; **must NOT share user across prod, staging, or test DBs**. |
| `MONGO_TEST_URL` | Automated `npm run test:db` integration DB | Dedicated `aaharnest_test_runner` user scoped **only** to `aaharnest_test` | Prevents `mongo-live.test.js` (`clearTestDatabase()`) from ever reaching staging/prod data. |
| `OTP_SECRET` | Customer OTP hashing (`server/security/otp.js`) & `an_session` HMAC signing | `openssl rand -base64 48` | Invalidates pending OTP challenges and existing customer `an_session` tokens (users re-login cleanly). |
| `STUDIO_SECRET_KEY` | Admin Studio `an_studio` HMAC/TOTP encryption & session signing | `openssl rand -base64 48` | **Critical:** Logs out active Admin Studio sessions (`an_studio`); if TOTP secrets in DB are encrypted with `STUDIO_SECRET_KEY`, coordinate MFA re-enrollment or verify migration compatibility before rotating on an already-live DB! |
| `WEBHOOK_CRON_SECRET` | Authenticates `deploy/cron/aaharnest-cron.sh` calls (`payments-expire`) | `openssl rand -base64 48` | Update `.env` and cron host atomically so `aaharnest-cron.sh` stays synchronized. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Payment capture & signed webhook verification (`RAZORPAY_ALLOW_LIVE`) | Razorpay Live/Test Dashboard | Staging uses `rzp_test_*` (`RAZORPAY_ALLOW_LIVE=false`); Production uses newly issued `rzp_live_*` + rotated webhook secret in Razorpay Dashboard. |
| `RESEND_API_KEY` | Transactional order/OTP/support email delivery | Resend API Dashboard | Old key revoked immediately after new key passes test email check. |
| `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` | Optional SMS OTP delivery | MSG91 Dashboard | Rotate if enabled (`SMS_PROVIDER=msg91`). |
| `GOOGLE_MAPS_BROWSER_KEY` | Storefront address autocomplete | Google Cloud Console | Restrict by HTTP referrer (`https://aaharnest.com/*`, `https://staging.aaharnest.com/*`) + Places/Maps JS API scope only. |
| `BACKUP_GPG_RECIPIENT` / `BACKUP_PASSPHRASE_FILE` | Encrypts `.env` as `env.gpg` in `deploy/backup/backup.sh` | Dedicated GPG keypair or `openssl rand -base64 48` stored in `/etc/aaharnest/backup.passphrase` (`0600`) | Offline key copy stored securely outside the VPS (password manager / hardware vault). |

---

## 3. Step-by-Step Execution Sequence

### Phase A — Atlas Database User Segregation (Do First)

1. In MongoDB Atlas **Database Access**:
   - Create `aaharnest_prod_app` with role `readWrite` scoped **only** to database `aaharnest` (or configured production `DB_NAME`).
   - Create `aaharnest_staging_app` with role `readWrite` scoped **only** to `aaharnest_staging`.
   - Create `aaharnest_test_runner` with role `readWrite` scoped **only** to `aaharnest_test`.
2. In Atlas **Network Access**:
   - Ensure Production/Staging Atlas IP allowlist permits only the VPS static IP(s) and authorized operator CIDR ranges (remove any `0.0.0.0/0` wildcard).
3. Update `MONGO_URL` (staging) and `MONGO_TEST_URL` separately; verify with a read-only `connectionStatus` check that each user returns **only one** database role.
4. Once confirmed, **delete** the old shared Atlas database user immediately.
5. Run `npm run test:db` against the isolated `aaharnest_test_runner` credential to confirm all 4 replica-set integration tests pass cleanly.

### Phase B — Provision GPG Backup Encryption (Before Touching `.env` Secrets)

1. Generate GPG recipient key or `0600` passphrase file on VPS (plus offline recovery copy in team vault):
   ```bash
   umask 077
   openssl rand -base64 48 > /etc/aaharnest/backup.passphrase
   chown aaharnest:aaharnest /etc/aaharnest/backup.passphrase
   chmod 0600 /etc/aaharnest/backup.passphrase
   ```
2. Set `BACKUP_PASSPHRASE_FILE=/etc/aaharnest/backup.passphrase` (or `BACKUP_GPG_RECIPIENT=<key-id>`) in `/home/aaharnest/app/.env`.
3. Run a test `backup.sh` execution and confirm `env.gpg` is created and decryptable offline, and **zero** plaintext `.env` exists in `/var/backups/aaharnest/`.

### Phase C — Pre-Cutover Maintenance Window & Secret Generation

1. Announce brief maintenance window (if rotating customer-facing session/payment keys on live traffic).
2. Generate fresh values for `OTP_SECRET`, `STUDIO_SECRET_KEY`, and `WEBHOOK_CRON_SECRET`.
3. Update `.env` (`0600`, `aaharnest:aaharnest`) with rotated Atlas URI (`APP_ENV=production`, `DB_NAME=aaharnest`, `SEED_ON_STARTUP=false`, `CSP_REPORT_ONLY=false`), freshly issued Razorpay Live keys/webhook secret, Resend key, restricted Maps browser key, and explicit `CORS_ORIGINS`.
4. Ensure `frontend/.env.production` sets `GENERATE_SOURCEMAP=false` and accurate public `REACT_APP_*` URLs (zero server secrets).

### Phase D — Super Admin Credential & MFA Reset

1. Execute `npm run studio:provision-admin` (or rotate existing Super Admin credentials on first login) using a strong unique password stored only in the operator vault.
2. Verify mandatory password change and enroll TOTP MFA (`an_studio` `mfa_setup` -> `full` stage) immediately upon first Studio login.
3. Confirm old/legacy developer/Emergent staff accounts in `staff_users` are disabled or rotated and verified in `audit_logs`.

### Phase E — Restart, Cron Sync & Purge Legacy Plaintext Artifacts

1. Restart service: `sudo systemctl restart aaharnest-node` and verify startup logs show successful `validateDatabaseTarget()` + Mongo Replica Set connection (zero secret values logged).
2. Update Razorpay Webhook Dashboard with the new `RAZORPAY_WEBHOOK_SECRET`, then trigger `aaharnest-cron.sh` manually once to confirm `WEBHOOK_CRON_SECRET` authentication returns HTTP `200`.
3. Revoke all pre-cutover Razorpay, Resend, MSG91, Google Maps, and legacy Emergent API keys/tokens in vendor consoles.
4. Purge any historical pre-Phase-1 unencrypted `backend.env` files from VPS `/var/backups/aaharnest/*` and off-site `rclone` buckets **only after** verifying the new encrypted `backup.sh` + `restore.sh` drill succeeds.

---

## 4. Post-Rotation Verification Checks (Zero-Secret Output)

| Check | Command / Action | Expected Result |
| :--- | :--- | :--- |
| Health endpoint (`isProd=true`) | `curl -s https://aaharnest.com/api/health` | HTTP `200`, `status: "ok"`, `db: "aaharnest"`, `env: "production"`, boolean integration flags `true`, zero secrets returned. |
| Cron endpoint external block | `curl -i https://aaharnest.com/api/cron/payments-expire` | HTTP `403` from Nginx edge (`deny all`). |
| Customer auth + OTP | Login flow on Storefront | Fresh `an_session` issued (`HttpOnly; Secure`); old sessions rejected cleanly. |
| Admin Studio login + MFA | Login flow on `https://admin.aaharnest.com` | Password + TOTP MFA succeeds; `STUDIO_DIRECTIVES` CSP + `X-Frame-Options: DENY` active. |
| Razorpay test/live checkout + webhook | Controlled ₹1 test/live order or sandbox verification | Payment signature + webhook HMAC pass cleanly. |
| Encrypted backup snapshot | Inspect latest `/var/backups/aaharnest/<ts>/` | Contains Mongo archive, media archive, manifest JSON, and `env.gpg` — zero plaintext `.env`. |
