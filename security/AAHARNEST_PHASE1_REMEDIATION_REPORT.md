# AaharNest — Phase 1 Critical (P0) Remediation Report

- **Workspace:** `C:\Users\sahoo\antigravity\aaharnest-web`
- **Branch / Baseline Commit:** `staging` @ `846a6faca45efe7aa74abecfb3063ac21542a343` (`main` unchanged @ `3f8cb534f5fa145794e1336fe5582d3baab934da`)
- **Authorized Scope:** Phase 1 Critical (`P0`) remediation only (`C1`, `C2`, and code/script portion of `C3`). No `P1`–`P3` items implemented, no `.env` values modified, no live DB/production/mobile changes, no Git commit/push.

---

## 1. Original Vulnerabilities & Corrections Implemented

### C1 — Unauthenticated Support Chat IDOR, Customer PII Exposure, & Message Injection
- **Original Vulnerability:** `GET /api/support/chat/:id`, `POST /api/support/chat/:id/message`, and `GET /api/support/tickets/:number?chat_id=...` had no ownership or capability authorization. Any caller knowing/guessing a `chatId` (or reading `an_support_chat_id` from `localStorage`) could read transcripts, customer `name`/`email`/`phone`, order numbers/statuses embedded in greetings, inject arbitrary messages, and trigger ticket creation + outbound emails. `/support/*` also lacked `Cache-Control: no-store`.
- **Correction Implemented:**
  - **Guest & Registered Authorization (`server/repositories/support-repo.js`, `server/routes/support.js`):**
    - `startChat()` generates a 256-bit CSPRNG secret (`${chatId}.${secret}`), stores **only** `capability_hash = sha256("${chatId}:${secret}")` in MongoDB `chat_sessions`, sets `capability_expires_at` (7-day TTL) and `capability_revoked: false`.
    - `POST /api/support/chat/start` delivers the capability exclusively in an **`HttpOnly`, `SameSite`, `Secure` (HTTPS/prod) cookie `an_chat`** scoped to `path: "/api/support"` (`server/security/csrf.js`). Raw capability secrets are not returned in JSON. `X-Chat-Token` header is accepted alongside `an_chat` for non-cookie API clients.
    - `authorizeChatAccess()` enforces: UUID format check, non-revoked & non-expired capability check, strict `user.id === chat.user_id` ownership for authenticated customer chats (`401`/`403`), and constant-time (`timingSafeMatch`) chat-bound capability validation for guest chats (`401`/`403`).
    - Only authenticated users trigger customer `orders` lookups for chat greetings; guest chats never disclose order details.
    - `GET /api/support/chat/:id` and `GET /api/support/chat/current` strip `email` and `phone` (returning only `{ name }`).
    - `GET /api/support/tickets/:number` runs `authorizeChatAccess()` and binds ticket lookup strictly to `{ ticket_number, chat_id: chat.id }`, closing email-collision ticket reads across different chats.
    - `POST /api/support/chat/:id/message` enforces authorization, strict Zod schema (`.strict()`), `2000`-char message limits, `CHAT_MAX_MESSAGES = 200` thread cap, and dual per-chat/per-IP rate limiting before persisting messages or triggering tickets/emails.
    - `POST /api/support/chat/:id/close` revokes `capability_revoked = true` and clears `an_chat`. Logout (`clearAuthCookies`) also clears `an_chat`.
    - Added `/support` to `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow` middleware in `server/routes/index.js`; projected `capability_hash: 0` in `server/routes/studio-care.js`; added indexes on `chat_sessions.user_id` and `chat_sessions.capability_expires_at` in `server/db.js`.
  - **Frontend (`frontend/src/components/SupportChat.jsx`):**
    - Removed `window.localStorage` (`an_support_chat_id`) completely.
    - Opening the chat panel restores any active authorized session lazily via `GET /api/support/chat/current` backed by `HttpOnly` cookies / session cookies; "New Chat" calls `POST /api/support/chat/:id/close` to revoke the server capability.

### C2 — Off-by-One `clientIp()` Trusted-Proxy Parsing
- **Original Vulnerability:** `server/security/rate-limit.js` computed `fwd[fwd.length - (trustedProxyHops + 1)]`, which selected attacker-supplied leftmost `X-Forwarded-For` values when proxied behind CloudPanel Nginx (`TRUSTED_PROXY_HOPS=1`), and ignored `trustedProxyHops = 0` when `X-Forwarded-For` was present. `server/security/studio-auth.js` also evaluated `config?.trustedProxyHops || 1`, coercing `0` to `1`.
- **Correction Implemented:**
  - Replaced custom array-offset logic in `server/security/rate-limit.js` with `proxy-addr` (`createTrustProxyFn`, `clientIp`) + `net.isIP()` validation (`normalizeValidIp`):
    - `trustedProxyHops <= 0`: completely ignores `X-Forwarded-*` headers and uses socket/normalized peer IP.
    - `trustedProxyHops >= 1`: requires direct socket peer (`hopIndex === 0`) to match `trustedProxyIps` (default `["loopback"]` via `TRUSTED_PROXY_IPS` in `server/config/env.js`), walks at most `trustedProxyHops` right-to-left hops, verifies explicit upstream proxy IPs when configured beyond `"loopback"`, and rejects malformed/non-IP forwarded values cleanly back to socket IP.
  - Wired `server/app.js` `app.set("trust proxy", ...)` to the exact same `createTrustProxyFn(config.trustedProxyHops, config.trustedProxyIps)` predicate.
  - Fixed `config?.trustedProxyHops || 1` -> `config?.trustedProxyHops ?? 1` in `server/security/studio-auth.js` (applied across audit logs and `staff_sessions`).
  - Hardened `deploy/nginx/cloudpanel-node-vhost.conf` to set `proxy_set_header X-Forwarded-For $remote_addr;` (dropping client-forged XFF headers at the edge Nginx layer) and documented single-proxy vs Cloudflare topology in `DEPLOYMENT.md` & `.env.example`.

### C3 — Hardened Backup, Restore, & Cron Credential Handling
- **Original Vulnerability:** `deploy/backup/backup.sh` copied plaintext `.env` into `/var/backups/aaharnest/<timestamp>/backend.env` and invoked `mongodump --uri="$MONGO_URL"` (exposing DB credentials in `ps`). `deploy/backup/restore.sh` used `mongorestore --uri="$MONGO_URL"`. `deploy/cron/aaharnest-cron.sh` passed `-H "Authorization: Bearer $SECRET"` on the CLI. All three defaulted `ENV_FILE` to legacy `/home/aaharnest/app/backend/.env`.
- **Correction Implemented:**
  - Removed plaintext `.env` copy cleanly from `deploy/backup/backup.sh` and added an invariant check rejecting any `*.env` file inside the backup folder.
  - Updated `backup.sh` and `restore.sh` to write `MONGO_URL` into a temporary `0600` (`mktemp` + `umask 077` + `trap` cleanup) YAML `--config` file passed to `mongodump --config=` / `mongorestore --config=`, eliminating CLI secret exposure.
  - Added optional authenticated GPG encryption (`env.gpg` via `BACKUP_GPG_RECIPIENT` or external `BACKUP_PASSPHRASE_FILE` validated to sit outside `BACKUP_DIR`), plus `gzip -t` and `tar -tzf` archive integrity verification.
  - Updated `deploy/cron/aaharnest-cron.sh` to pass `Authorization: Bearer ...` via a `0600` temporary `curl -K` config file (`trap` cleaned) and aligned all script defaults cleanly to `/home/aaharnest/app/.env` and `http://127.0.0.1:3000`.
  - Updated `DEPLOYMENT.md` backup and proxy guidance, and authored `security/AAHARNEST_SECRETS_ROTATION_CHECKLIST.md` + `security/AAHARNEST_BACKUP_RECOVERY_NOTES.md`.

---

## 2. Modified & Created Files Inventory

- **Modified Tracked Files (20):**
  - `.env.example`
  - `DEPLOYMENT.md`
  - `deploy/backup/backup.sh`
  - `deploy/backup/restore.sh`
  - `deploy/cron/aaharnest-cron.sh`
  - `deploy/nginx/cloudpanel-node-vhost.conf`
  - `frontend/src/components/SupportChat.jsx`
  - `package.json`
  - `server/app.js`
  - `server/config/env.js`
  - `server/db.js`
  - `server/repositories/support-repo.js`
  - `server/routes/index.js`
  - `server/routes/studio-care.js`
  - `server/routes/support.js`
  - `server/security/csrf.js`
  - `server/security/rate-limit.js`
  - `server/security/studio-auth.js`
  - `server/tests/security.test.js`
  - `server/validators/schemas.js`
- **Created Files (5 new files in Phase 1 + 3 Phase 0 files already under `security/`):**
  - `server/tests/phase1-p0-security.test.js`
  - `security/AAHARNEST_PHASE1_REMEDIATION_REPORT.md`
  - `security/AAHARNEST_PHASE1_SECURITY_TEST_REPORT.md`
  - `security/AAHARNEST_SECRETS_ROTATION_CHECKLIST.md`
  - `security/AAHARNEST_BACKUP_RECOVERY_NOTES.md`

---

## 3. Compatibility Impact & Remaining Scope

- **Backward Compatibility:** Authenticated customers and guest visitors continue using the `SupportChat` widget seamlessly across page reloads via `HttpOnly` `an_chat` cookies (`GET /api/support/chat/current`), while stale/unauthenticated `chat_id` values in `localStorage` can no longer hijack sessions. Existing `startChat` callers relying solely on raw `GET /support/chat/:id` without session or `an_chat` cookie / `X-Chat-Token` are intentionally denied (`401`).
- **Remaining Risks (Deferred to Authorized Phases 2 & 3):** P1 High (`H1` CSP disabled, `H2` Studio coins/care PII masking, `H3` tracking/evidence URL XSS checks & Studio Zod/MFA step-up, `H4` `/auth/check` enumeration & `DELETED` login cookie gap, `H5` mobile OTP race & secret startup check, `H6` `zod <4.6.6`) and P2/P3 items remain unimplemented per strict Phase 1 scope.
- **External Infrastructure / Unverified Items:** Live VPS Nginx reload, actual `mongodump`/`mongorestore` run against production/staging MongoDB, off-site `rclone` sync, external GPG passphrase provisioning, and historical secret rotation (`security/AAHARNEST_SECRETS_ROTATION_CHECKLIST.md`) require operator execution on target infrastructure.
