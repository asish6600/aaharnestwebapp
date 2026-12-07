# AaharNest — Pre-Production Secrets Rotation & Git Hygiene Checklist

> **Operational Policy:** Phase 1 does **not** rotate live credentials, rewrite Git history, or inspect `.env` secrets automatically. Execute this checklist cleanly under a planned maintenance window **before production cutover**.

---

## 1. Documented / Observed Exposure Locations (Without Displaying Secrets)

1. **Prior Emergent Repository History & Environment Snapshots (External / Historical):**
   - Documented in `DEPLOYMENT.md` (§11, lines 228–234) and `MIGRATION_REPORT.md` (§2, line 70): prior Git history contained old `.env` values and hardcoded preview test passwords (`*` references replaced by `os.environ.get` / placeholders in the current active repo).
2. **Legacy Python Test Files Still Tracked Under `backend/tests/`:**
   - References to legacy test credentials exist in:
     - `backend/tests/growth_ai_smoke.py`
     - `backend/tests/test_aaharnest.py`
     - `backend/tests/test_admin.py`
     - `backend/tests/test_know_your_food.py`
   - *Action:* Audit/purge `backend/tests/` strings and rotate any overlapping Super Admin password before reusing across environments.
3. **Existing Historical Host Backups Created Prior to Phase 1 Hardening (`C3`):**
   - Previous runs of `deploy/backup/backup.sh` on any VPS saved unencrypted `.env` copies (`backend.env`) inside `/var/backups/aaharnest/<timestamp>/` and any off-site `rclone` mirrors.

---

## 2. Mandatory Pre-Cutover Credential Rotation Matrix

| System / Credential | Env Key(s) | Rotation Impact & Notes | Priority |
|---|---|---|---|
| **MongoDB Users** | `MONGO_URL` (`aaharnest_app`, `root_admin`) | Rotate passwords via `db.changeUserPassword(...)`; update `.env` (`0600`), restart `aaharnest-node.service`; confirm `authSource` matches | **P0 Before Cutover** |
| **Admin Studio Encryption Key** | `STUDIO_SECRET_KEY` | Generate fresh 32+ byte random key (`openssl rand -base64 48`). **Impact:** invalidates encrypted `staff.mfa_secret_enc` & Google OAuth tokens -> run `node server/scripts/provision-super-admin.js reset-mfa --email <staff>` and reconnect Google Search Console/Analytics/Merchant | **P0 Before Cutover** |
| **Customer & Mobile OTP Secret** | `OTP_SECRET` | Generate fresh 32+ byte random secret; old pending SMS OTPs expire within 10 min | **P0 Before Cutover** |
| **Cron Endpoint Shared Secret** | `WEBHOOK_CRON_SECRET` | Generate fresh 32+ byte random secret; deploy `.env` cleanly to Node service & cron env (`/home/aaharnest/app/.env`) | **P0 Before Cutover** |
| **Super Admin & QA Staff Accounts** | `ADMIN_PASSWORD` + DB `staff` | Rotate initial Super Admin password via Studio; verify MFA enabled for all staff; delete any `@qa.aaharnest.com` test staff (`DEPLOYMENT.md` §11) | **P0 Before Cutover** |
| **Razorpay Gateway & Webhook Keys** | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Rotate keys & webhook signing secret in Razorpay Dashboard (`test` mode first; only enable `RAZORPAY_ALLOW_LIVE=true` after go-live check) | **P0 Before Cutover** |
| **Resend Transactional Email API Key** | `RESEND_API_KEY` | Create new domain-scoped sending key in Resend; revoke legacy/Emergent keys | **P0 Before Cutover** |
| **AI Provider Tokens** | `AI_API_KEY` (Gemini), `CLOUDFLARE_API_TOKEN`, `PERPLEXITY_API_KEY` | Issue new least-privilege API keys; revoke prior preview/legacy keys | **P1 Before Cutover** |
| **AWS S3 / Storage Credentials (if S3 used)** | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Rotate IAM keys if `STORAGE_BACKEND=s3` is enabled | **P1 (if used)** |
| **Google OAuth Client Secret / Maps Key** | `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_MAPS_BROWSER_KEY` | Rotate OAuth secret in Google Cloud Console; restrict `GOOGLE_MAPS_BROWSER_KEY` strictly by HTTP referrer (`aaharnest.com`, `admin.aaharnest.com`) | **P1 Before Cutover** |

---

## 3. Git History & Prior Backup Cleanup Procedure (Separate Approved Runbook)

1. Audit legacy `backend/tests/` files and remove/deprecate stale hardcoded strings or remove legacy `backend/` completely once cutover confidence is signed off.
2. Push production code from a fresh private repository (or clean orphan commit after all secrets are rotated), so zero historical `.env` snapshots remain reachable in Git history.
3. On staging/VPS hosts, securely wipe/shred any legacy pre-Phase-1 unencrypted `backend.env` copies inside `/var/backups/aaharnest/*` and off-site `rclone` buckets **only after** verifying fresh encrypted backups and completing credential rotation above.
4. Confirm `.env` file permissions on the VPS (`chown root:aaharnest` or `aaharnest:aaharnest`, `chmod 600 /home/aaharnest/app/.env`).
