# AaharNest — Phase 1 Security Verification & Test Report

- **Target:** `staging` (`846a6faca45efe7aa74abecfb3063ac21542a343` + Phase 1 P0 working-tree changes)
- **Test Mode:** Read-only & isolated in-memory mock-DB (`server/tests/helpers/mock-db.js`) + isolated `/tmp` stubbed shell execution + local production frontend build (`frontend/build`, gitignored). No live staging/production databases were modified.

---

## 1. Executed Test & Build Matrix

| Check | Command | Result | Scope & Conditions |
|---|---|---|---|
| **Backend Lint / Syntax** | `npm run lint` | **PASS (exit 0)** | `node --check` on server entrypoints, routes, security modules, services, scripts (`server/app.js`, `server/db.js`, `server/routes/support.js`, `server/security/studio-auth.js`, etc.) |
| **Phase 1 P0 Security + Unit Security Suites** | `node --test server/tests/security.test.js server/tests/phase1-p0-security.test.js` | **9 / 9 PASS (0 fail, 0 skipped)** | Covered Argon2id, OTP generation, sessions, CSRF, C1 chat authorization/revocation/expiry, C2 proxy chains/XFF spoofing/audit logs, C3 script assertions |
| **Full Unit & Regression Suite** | `npm run test:unit` (11 suites) | **79 / 79 PASS (0 fail, 0 skipped)** | All 76 baseline tests preserved (except updating the old buggy `clientIp` offset expectation in `security.test.js`) + 3 new C1/C2/C3 comprehensive test suites (`phase1-p0-security.test.js`) |
| **Frontend Production Build** | `npm run build:frontend` (`yarn --cwd frontend build`) | **PASS (exit 0)** | Compiled `SupportChat.jsx` cleanly into `frontend/build` (`32.53s`) |
| **POSIX Shell Syntax Check** | `sh -n deploy/backup/backup.sh deploy/backup/restore.sh deploy/cron/aaharnest-cron.sh` | **PASS (exit 0)** | Verified POSIX `sh` syntax after LF normalization |
| **Isolated Backup / Restore / Cron & GPG Test** | Isolated `/tmp/p1-bk-test.*` mock `mongodump` / `mongorestore` / `curl` + real `gpg` | **PASS (exit 0)** | Verified `--config` YAML (no password in CLI args), `-K` curl config (no bearer secret in CLI args), zero `.env` in backup folder, key-inside-backup-dir rejection, AES-256 `env.gpg` encrypt & decrypt parity, temp file cleanup |
| **Git Diff Whitespace / Hygiene** | `git diff --check` | **PASS (exit 0)** | Zero conflict markers or trailing whitespace errors |
| **Live DB Suite (`test:db`) & Live VPS `mongodump`** | *Not executed* | **Unverified externally** | Real MongoDB `test:db`, CloudPanel Nginx live reload, and real `mongodump`/`mongorestore` binary on Ubuntu VPS require operator verification in staging |

---

## 2. Negative & Positive Security Coverage Summary

- **C1 (`server/tests/phase1-p0-security.test.js`):**
  - Customer A creates authenticated chat (receives `HttpOnly` `an_chat` cookie only, no secret in JSON, greeting reflects Customer A's order `AN-PRIV-1001`, `Cache-Control: no-store` & `X-Robots-Tag: noindex, nofollow` set).
  - Customer B fails (`403`) reading or posting to Customer A's chat even when replaying Customer A's `X-Chat-Token`. Zero tickets created, zero emails dispatched.
  - Anonymous client without capability fails (`401`) on Customer A's chat, guest chats, message posting, and ticket lookups; zero tickets/emails triggered.
  - Guest 1 accesses own chat & `/support/chat/current` cleanly without order disclosure or raw `email`/`phone` PII; Guest 1 fails (`403`) on Guest 2's chat and fails (`404`) looking up Customer A's pre-existing ticket by shared email collision.
  - Tampered (`tampered`), revoked (`POST /close`), and expired (`capability_expires_at` past) capabilities are all denied (`401`); `/current` resets cookie when expired/revoked.
- **C2 (`server/tests/security.test.js`, `server/tests/phase1-p0-security.test.js`):**
  - `hops=0` ignores forged XFF (`198.51.100.10` retained).
  - `hops=1` handles single XFF (`203.0.113.5`) and leftmost forged XFF (`1.1.1.1, 203.0.113.5` -> `203.0.113.5`).
  - `hops=2` walks 2 hops from right (`1.1.1.1, 203.0.113.5, 172.70.1.2` -> `203.0.113.5`).
  - Malformed headers (`not-an-ip`, `:8080` port suffix) fall back cleanly to socket peer (`127.0.0.1`).
  - Untrusted direct TCP connection (`198.51.100.44`) cannot spoof XFF (`198.51.100.44` retained).
  - Live Express HTTP rate limiter trips `429` on 6th `/api/support` call despite attacker rotating leftmost XFF bytes; Admin Studio `audit_logs` records `203.0.113.88` (not `1.1.1.1`) and respects `trustedProxyHops = 0`.
- **C3 (`server/tests/phase1-p0-security.test.js` + `/tmp` isolated shell test):**
  - Confirmed scripts use `umask 077`, temporary `0600` `--config` / `-K` files cleaned on exit, GPG AES-256 encryption succeeds when passphrase file sits outside backup directory, and zero `*.env` files exist in backups.
