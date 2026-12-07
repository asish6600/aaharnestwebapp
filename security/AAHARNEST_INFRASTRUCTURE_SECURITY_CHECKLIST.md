# AaharNest — Infrastructure Security Checklist (Staging & Production Cutover)

**Baseline Commit:** `8fb6ea7b58096c58a59f387448352bc791ebd4de` (`staging`)
**Reference Docs:** `DEPLOYMENT.md`, `deploy/nginx/cloudpanel-node-vhost.conf`, `deploy/systemd/aaharnest-node.service`, `deploy/backup/`, `deploy/cron/`

Use this checklist as a mandatory pre-launch gate before promoting `staging` to production.
Status keys: `Verified` | `Failed` | `Not accessible` | `Not tested` | `Requires manual operator action`.

---

## 1. Host Firewall, Ports & SSH Hardening

| ID | Control | Current Status | Verification / Command | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- |
| NET-01 | Public firewall allows only required ports | `Not accessible` | `sudo ufw status verbose` (or CloudPanel Firewall UI) | Only `22/tcp` (ideally IP-restricted), `80/tcp`, `443/tcp`, and `8443/tcp` (CloudPanel restricted IP) allowed externally. |
| NET-02 | Node upstream & DB ports closed externally | `Not accessible` | External port scan / `ss -tulnp` | `127.0.0.1:3000` (and legacy `8001` / `27017` if unused) bound to loopback only, unreachable from public internet. |
| NET-03 | SSH key-only authentication | `Not accessible` | Check `/etc/ssh/sshd_config` (`PasswordAuthentication no`, `PermitRootLogin prohibit-password`) | Password SSH disabled; operator key management restricted. |

---

## 2. CloudPanel Nginx Reverse Proxy & Edge Security

| ID | Control | Current Status | Verification / Command | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- |
| NGX-01 | Active vhost uses Node upstream (`3000`/`3001`), not legacy Python (`8001`) | `Not accessible` / `Requires manual operator action` | `sudo nginx -T \| grep -E "server_name\|proxy_pass\|X-Forwarded"` | `proxy_pass http://127.0.0.1:3000;` (or staging port); legacy `8001` snippet removed/disabled. |
| NGX-02 | Client IP forwarding prevents `X-Forwarded-For` spoofing | `Not accessible` | Verify vhost uses `proxy_set_header X-Forwarded-For $remote_addr;` | Matches Express `TRUSTED_PROXY_HOPS=1` and `TRUSTED_PROXY_IPS=loopback`; never uses `$proxy_add_x_forwarded_for` behind single Nginx hop. |
| NGX-03 | Internal cron endpoint blocked at edge | `Not accessible` | `curl -i https://<domain>/api/cron/health` from external IP | Returns `403 Forbidden` via `location ^~ /api/cron/ { deny all; return 403; }`. |
| NGX-04 | Admin Studio (`admin.aaharnest.com` / `/studio*`) receives `STUDIO_DIRECTIVES` CSP | `Requires manual operator action` | `curl -sI https://admin.aaharnest.com/` | Response sends `frame-ancestors 'none'`, `script-src 'self'`, `connect-src 'self'`, `frame-src 'none'` (either via dedicated Admin Nginx vhost or proxying HTML to Express instead of static `location = /index.html` Storefront block). |
| NGX-05 | Storefront CSP (`STOREFRONT_DIRECTIVES`) matches third-party origins | `Verified` (Express) / `Not tested` (Live Nginx) | Inspect live response headers on `/` & `/en/shop` | Enforces `Content-Security-Policy` cleanly after completing Report-Only soak (`AAHARNEST_CSP_STAGING_VALIDATION_PLAN.md`). |
| NGX-06 | TLS 1.2/1.3 & HSTS enabled (`isProd=true`) | `Not accessible` | `curl -sI https://<domain>/ \| grep -i strict-transport` | Valid Let's Encrypt/TLS cert; `Strict-Transport-Security: max-age=31536000; includeSubDomains` active. |
| NGX-07 | Security & Anti-Indexing headers on private routes | `Verified` (Express) | `curl -sI https://<domain>/en/admin` and `/robots.txt` | Private routes emit `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow`; Admin/Studio emit `X-Frame-Options: DENY` and `Referrer-Policy: same-origin`; non-prod `robots.txt` emits `Disallow: /`. |
| NGX-08 | `Permissions-Policy` header | `Requires manual operator action` | Check Nginx/Helmet headers | Optionally add `Permissions-Policy: camera=(), microphone=(), geolocation=(self)` at Nginx vhost level if browser capability restriction is required by policy. |

---

## 3. Application Process, Filesystem & Cookie Hardening

| ID | Control | Current Status | Verification / Command | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- |
| APP-01 | Unprivileged `systemd` service & umask (`deploy/systemd/aaharnest-node.service`) | `Verified` (Template) / `Not accessible` (VPS) | `systemctl status aaharnest-node` | Runs as `aaharnest:aaharnest`, `UMask=0027`, `NoNewPrivileges=true`, `ProtectSystem=full`. |
| APP-02 | `.env` file ownership and permissions | `Not accessible` | `stat -c "%a %U:%G" /home/aaharnest/app/.env` | Mode `600` (`-rw-------`), owned by `aaharnest:aaharnest`. |
| APP-03 | `CORS_ORIGINS` allowlist strictness (`server/app.js`, `server/config/env.js`) | `Verified` (Code) | Check `.env` & test `Origin: https://evil.example` | Wildcard `*` rejected; only explicit HTTPS storefront/admin origins permitted with `credentials: true`. |
| APP-04 | Session & CSRF cookie flags (`server/security/csrf.js`, `server/security/studio-auth.js`) | `Verified` (Code) | Inspect `Set-Cookie` headers over HTTPS | `an_session`, `an_studio`, `an_chat` (`path=/api/support`), `an_cart` use `HttpOnly; Secure` (`an_csrf` non-HttpOnly double-submit token with `Secure`); `SameSite=Lax` (or `None` only if `CORS_ORIGINS` is populated over HTTPS). |
| APP-05 | Public `/api/health` zero-secret disclosure | `Verified` (Code) | `curl -s https://<domain>/api/health` | Returns status booleans + `db` + `env` only; zero secrets, URIs, or stack traces leaked. |
| APP-06 | `CSP_REPORT_ONLY`, GPG backup vars in staging/prod `.env` | `Requires manual operator action` | Check `.env` key names (never print values) | Set `CSP_REPORT_ONLY=false` after validation; configure `BACKUP_GPG_RECIPIENT` or `BACKUP_PASSPHRASE_FILE`. Document vars in `.env.example` in next maintenance PR. |

---

## 4. MongoDB Atlas Isolation & Least Privilege

| ID | Control | Current Status | Verification / Command | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- |
| DB-01 | Dedicated DB user per environment (`prod`, `staging`, `test`) | **`Failed`** | Run `connectionStatus` check per URI | **BLOCKER:** Split shared staging/test user into `aaharnest_prod_app` (`readWrite@aaharnest`), `aaharnest_staging_app` (`readWrite@aaharnest_staging`), and `aaharnest_test_runner` (`readWrite@aaharnest_test`). Zero cross-DB roles. |
| DB-02 | Replica Set active for ACID transactions | `Verified` (`aaharnest_test` URI) / `Not accessible` (Prod URI) | Check `db.hello()` / `isMaster` | Replica set enabled (`replicaSet: true`) for stock/order/refund transactions. |
| DB-03 | Atlas IP Access List restricted | `Not accessible` | Check MongoDB Atlas Network Access UI | Only VPS static egress IP(s) and authorized admin/CI IPs listed; no `0.0.0.0/0` in production. |
| DB-04 | Application-layer DB target guard (`server/db.js`) | `Verified` | `APP_ENV` vs `DB_NAME` startup validation | `production` blocks `staging`/`test` DB names; `staging` requires `aaharnest_staging`; `test` requires `aaharnest_test`; `SEED_ON_STARTUP` forced `false` in production. |

---

## 5. Encrypted Backups, Cron Jobs & Restore Drills

| ID | Control | Current Status | Verification / Command | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- |
| BAK-01 | Encrypted `.env` archival in `backup.sh` (`env.gpg`) | `Requires manual operator action` | Verify `BACKUP_GPG_RECIPIENT` or `0600` `BACKUP_PASSPHRASE_FILE` set on VPS | `backup.sh` produces `env.gpg`; zero plaintext `.env` copies written to `/var/backups/aaharnest`. |
| BAK-02 | Automated off-site backup sync (`rclone`) | `Requires manual operator action` | Inspect `/etc/cron.d/aaharnest` & `rclone` remote | Daily encrypted backup replicated off-site immediately after local `backup.sh` completion. |
| BAK-03 | Legacy unencrypted `backend.env` backup purge | `Requires manual operator action` | Inspect VPS `/var/backups/aaharnest/*` & off-site bucket | Pre-Phase-1 unencrypted `backend.env` snapshots purged after verifying GPG backup restore works. |
| BAK-04 | End-to-end staging `restore.sh` drill | `Not tested` | Execute `restore.sh` into isolated staging/test target | Archive integrity (`gzip -t`, `tar -tzf`), collection counts, and media storage restored cleanly. |
| BAK-05 | Cron wrapper secret hygiene (`aaharnest-cron.sh`) | `Verified` (Repo) / `Not accessible` (VPS) | Check crontab under `aaharnest` user | Uses temp `0600` `curl -K` file; `X-Cron-Secret` never exposed in `ps` output. |

---

## 6. Verification Suites & Release Sign-Off

| ID | Control | Current Status | Command / Budget | Acceptance Criteria |
| :--- | :--- | :--- | :--- | :--- |
| TST-01 | Unit & security test suites (`npm run lint`, `npm run test:unit`) | `Requires manual operator action` (Post DB-01 / Deploy) | `npm run lint && npm run test:unit` (allow `>= 420s–600s` for `qa-assets.test.js`) | Zero failures; `qa-assets.test.js` Test #5 allocated adequate timeout (112 SKUs ≈ `~273s` per full pass). |
| TST-02 | Live Replica-Set DB test (`npm run test:db`) | `Not tested` | Run ONLY after DB-01 completes with `aaharnest_test`-only user | All 4 `mongo-live.test.js` suites pass without touching `aaharnest_staging`. |
| TST-03 | Frontend production bundle build | `Requires manual operator action` | `yarn --cwd frontend build` with `GENERATE_SOURCEMAP=false` | Zero `.map` files shipped; zero bundle secrets. |
| TST-04 | Staging CSP & E2E browser validation | `Not tested` | Execute `security/AAHARNEST_CSP_STAGING_VALIDATION_PLAN.md` | Zero unexpected CSP violations across Storefront & Admin Studio. |
