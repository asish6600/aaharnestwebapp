# AaharNest — Customer Data & Application Security Audit (Phase 0)

- **Repository:** `C:\Users\sahoo\antigravity\aaharnest-web`
- **Branch / Commit Reviewed:** `staging` @ `846a6faca45efe7aa74abecfb3063ac21542a343` (`main` @ `3f8cb534f5fa145794e1336fe5582d3baab934da`)
- **Audit Scope:** Read-only full-stack inspection of active Node.js/Express backend (`server/`), React SPA (`frontend/`), MongoDB schema/indexes (`server/db.js`), provisioning/seed scripts (`server/scripts/`, `server/migrations/`), deployment & backup configs (`deploy/`, `DEPLOYMENT.md`), and package dependencies (`package.json`, `frontend/package.json`).
- **Execution Mode:** Read-only code & config audit + read-only `npm run test:unit` (76/76 passing) and `npm audit --omit=dev`. No source files, tests, `.env`, database records, or infrastructure configs were modified. `.env` secret values were never read or printed.

---

## 1. Evidence & Verification Epistemology

Every claim in this audit separates what was directly observed from what requires target-host verification:

- **Verified implementation:** Behavior directly observed in `server/`, `frontend/`, or `deploy/` source files in this session.
- **Tested behavior:** Observed runtime test output from `npm run test:unit` (`76 pass, 0 fail, 0 skipped` on unit/mocked-DB suites; `test:db` / live VPS were not executed).
- **Configuration verified / not verified:** `.gitignore`, `.env.example`, and checked-in `deploy/` templates were inspected; live VPS `.env`, CloudPanel Nginx live vhost, MongoDB `mongod.conf` / user roles, Cloudflare WAF, OS firewall, and backup encryption status are **Configuration not verified** (external infrastructure dependencies).
- **Recommended but not implemented:** Controls proposed in this report and `security/AAHARNEST_REMEDIATION_PLAN.md` — nothing has been modified in Phase 0.

---

## 2. System Data-Flow Map (End-to-End Architecture)

1. **Browser & Storefront SPA (`frontend/src/`):**
   - Communicates via same-origin `/api` (proxied by CloudPanel Nginx) using `axios` (`frontend/src/lib/api.js` for customers, `frontend/src/studio/api.js` for Admin Studio staff).
   - Customer auth (`an_session` HttpOnly cookie + `an_csrf` double-submit JS-readable cookie) and Admin Studio auth (`an_studio` HttpOnly cookie + in-memory `X-Studio-CSRF` synchronizer token + `an_csrf`).
   - Browser persistence observed: `sessionStorage["an_checkout_draft"]` holds address/phone/name draft (`frontend/src/pages/Checkout.jsx`); `localStorage["an_support_chat_id"]` holds support chat UUID (`frontend/src/components/SupportChat.jsx`); `localStorage["an_consent_v1"]` stores analytics consent; no auth tokens or secrets in Web Storage.
2. **Ingress & Reverse Proxy (`deploy/nginx/cloudpanel-node-vhost.conf`, `server/app.js`):**
   - CloudPanel Nginx terminates TLS and forwards `/api/` to `127.0.0.1:3000` with `X-Forwarded-For $proxy_add_x_forwarded_for`, denying `/api/cron/` publicly.
   - Express (`server/app.js`) binds `helmet({ contentSecurityPolicy: false })`, strict CORS allowlist (filtering out `"*"`), `2mb` JSON body limit with `req.rawBody` capture for Razorpay HMAC verification, SSR SEO HTML injection (`server/services/seo-html.js`), and `/api` router (`server/routes/index.js`).
3. **API Layer, Auth, & Business Logic (`server/routes/`, `server/security/`, `server/services/`):**
   - **Customer Auth & Account (`/api/auth/*`, `/api/me/*`):** Email OTP (6-digit `crypto.randomInt`, Argon2id hash) + optional password (Argon2id PHC), SHA-256 hashed session tokens in `sessions` (24h idle, 14d max), mobile binding OTP via SMS (`hashMobileOtp` HMAC-SHA256 + `mobile_claims` unique index).
   - **Cart, Checkout, Payments, Invoices, Loyalty (`/api/cart/*`, `/api/orders/*`, `/api/payments/*`, `/api/webhooks/razorpay`, `/api/cron/payments-expire`):** Transactional MongoDB checkout (fails closed if replica-set transactions unsupported), server-side catalog pricing, Razorpay HMAC payment & webhook signature verification with `webhook_events` deduplication, idempotency keys, coin wallet ledger reconciliation, GST/HSN-gated PDF invoice generation.
   - **Support Chat & Tickets (`/api/support/*`):** Public support contact form (`support_requests`), rule-based AI chat widget (`chat_sessions`, `chat_messages`), auto-escalation to `support_tickets`, transactional email dispatch via Resend (`email-service.js`).
   - **Admin Studio (`/api/studio/*`, `/api/admin/*`):** Separate `staff` collection with 12-char password complexity policy, 5-attempt / 15-min account lockout, mandatory TOTP MFA + single-use 10 recovery codes, AES-256-GCM encrypted MFA secrets (`STUDIO_SECRET_KEY`), step-up TOTP for high-risk actions, dual approval on refunds above threshold, SHA-256 hash-chained `audit_logs` via CAS compare-and-set.
   - **Media & Compliance Vault (`/api/files/*`, `/api/studio/images/*`, `/api/studio/documents/*`):** Magic-byte + MIME + extension upload verification (`upload.js`), `sharp` derivative rendering (`image-pipeline.js`), path traversal prevention (`safeJoinWithin` + `fs.realpathSync`), `private/` block on public `/api/files/*`.
4. **Data Store & Scheduled Jobs (`server/db.js`, `deploy/cron/`, `deploy/backup/`):**
   - 58 allowlisted MongoDB collections with environment/DB isolation (`validateDatabaseTarget` rejecting prod/test cross-targeting).
   - Nightly backup script (`deploy/backup/backup.sh`) & 5-minute `payments-expire` cron (`deploy/cron/aaharnest-cron.sh`).

---

## 3. Data Classification Inventory

| Classification | Data Elements | Primary Storage / Transit Paths | Current Protection Posture |
|---|---|---|---|
| **Highly Sensitive** | Staff & customer `password_hash` (Argon2id), session token hashes, TOTP secrets (`mfa_secret_enc`), recovery code hashes, OTP hashes, Razorpay secrets, Resend/Gemini/Cloudflare/MongoDB credentials, `STUDIO_SECRET_KEY`, `WEBHOOK_CRON_SECRET`, `OTP_SECRET` | MongoDB (`users`, `sessions`, `staff`, `staff_sessions`, `staff_reset_tokens`, `auth_otps`, `mobile_otps`), `.env`, host backups | Strong hashing/GCM encryption in code; **GAP:** plaintext `.env` copied into backup folder (`backup.sh:17`), legacy history note in `DEPLOYMENT.md:234`, missing startup fail-fast if `OTP_SECRET`/`STUDIO_SECRET_KEY` absent |
| **Confidential (PII & Financial)** | Customer emails, mobile numbers, delivery addresses (name, street, landmark, lat/lng, PIN), order history, Razorpay payment/refund IDs, GST tax invoices, grievance filings, support tickets & chat transcripts, loyalty ledger, staff emails/audit IPs | MongoDB (`users`, `orders`, `addresses`, `refunds`, `support_tickets`, `chat_sessions`, `chat_messages`, `grievances`, `coin_ledger`, `audit_logs`), browser `sessionStorage` draft (`an_checkout_draft`), `localStorage` (`an_support_chat_id`) | Auth-scoped for `/me/*` & `/orders/*`; **CRITICAL GAP:** unauthenticated `/support/chat/:id` exposes customer PII, transcripts, and order numbers (`C1`); **HIGH GAP:** unmasked customer PII reachable by `support.manage` on `/studio/coins/customer` & care endpoints (`H2`) |
| **Internal** | Product cost/stock thresholds, `audit_logs`, `search_logs`, compliance vault docs (`compliance_documents`), unpublished drafts (`DRAFT` products/recipes/articles/legal), `coin_failures`, server health/config metadata | MongoDB, `server/storage/private/` | RBAC-gated in Studio & `private/` blocked on `/api/files/*`; **MEDIUM GAP:** `/api/health` exposes DB name, env, payment/email/live flags publicly (`M2`) |
| **Public** | Published catalog (`products`, `categories`), active deals/campaigns, published recipes/articles/FAQs/legal pages, sanitized `public` SEO/robots/sitemap/ads.txt, vendored/watermarked product images | MongoDB, `server/assets/`, `server/storage/aaharnest/img/`, SSR HTML | Strictly filtered to `PUBLISHED` items, `admin_managed`/`updated_by` stripped in public catalog/SEO responses |

---

## 4. Prioritized Security Findings

### Critical (P0)

#### [C1] Unauthenticated Support Chat IDOR, PII Disclosure, Message Injection, & Order Leakage
- **Verified implementation:**
  - `server/routes/support.js:80-88` (`GET /api/support/chat/:id`) and `server/routes/support.js:90-106` (`POST /api/support/chat/:id/message`) have **no authentication, no signed capability token, and no caller ownership check**, even when `chat.user_id` is populated (`server/repositories/support-repo.js:87`).
  - `supportRepo.getChat(chatId)` (`support-repo.js:111-131`) returns `customer: { name, email, phone }` plus full `messages` — where the initial assistant greeting at `support-repo.js:79-80` embeds an authenticated user's latest `order_number` and `status` — along with generated `ticket_number` values (`L128`).
  - `POST /api/support/chat/:id/message` accepts anonymous messages on any existing `chatId`, returns the entire conversation history (`support-repo.js:198-209`), and triggers `support_tickets` creation + email delivery to `chat.customer.email` (`L167-175`).
  - `frontend/src/components/SupportChat.jsx:75-88, 104` persists `chat_id` in `window.localStorage` (`an_support_chat_id`), compounding exposure on shared browsers or XSS.
- **Impact:** Unauthorized read/write access to any customer's support conversation, customer full name/email/phone PII, recent order number/status, and ticket spam/phishing vector if a `chatId` (UUIDv4) leaks via logs, Referer, localStorage, or XSS.

#### [C2] Off-by-One `clientIp()` Proxy Parsing Enables Complete IP Rate-Limit Bypass & Audit-IP Spoofing
- **Verified implementation:**
  - `deploy/nginx/cloudpanel-node-vhost.conf:17` sets `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, which appends the real TCP peer (`$remote_addr`) to the **right** side of `X-Forwarded-For` (`[..., <spoofed_client_hdr>, <real_client_ip>]`).
  - `server/security/rate-limit.js:39-49` computes:
    ```js
    if (fwd.length > trustedProxyHops) {
      return fwd[fwd.length - (trustedProxyHops + 1)];
    }
    return req.ip || req.socket?.remoteAddress || "unknown";
    ```
  - Note `server/app.js:31` already configures `app.set("trust proxy", config.trustedProxyHops)` (where Express `req.ip` inspects proxy hops properly), and `server/tests/security.test.js:132-137` explicitly locks in this off-by-one indexing.
- **Exploit Scenario (default `TRUSTED_PROXY_HOPS=1` behind CloudPanel Nginx):**
  1. **Legitimate client (no forged `X-Forwarded-For` header):** Nginx sends `X-Forwarded-For: <real_ip>`. `fwd.length === 1`, so `1 > 1` is `false`; `clientIp()` falls back to `req.ip` (wait: if Nginx -> `127.0.0.1` and `trust proxy = 1`, `req.ip` yields `<real_ip>`, OR if client sends 1 proxy behind Nginx with `TRUSTED_PROXY_HOPS=2`, fallback/indexing misaligns). More critically:
  2. **Attacker sending `X-Forwarded-For: 1.2.3.4`:** Nginx forwards `X-Forwarded-For: 1.2.3.4, <attacker_ip>`. Now `fwd.length === 2 > 1` -> `fwd[2 - (1 + 1)] = fwd[0] = "1.2.3.4"` — **the attacker-controlled spoofed IP**!
  3. **With Cloudflare + Nginx (`TRUSTED_PROXY_HOPS=2`):** Attacker sends `X-Forwarded-For: 1.2.3.4`, CF appends `<attacker_ip>`, Nginx appends `<cf_ip>` -> `fwd` has 3 items -> `fwd[3 - 3] = fwd[0] = "1.2.3.4"`!
- **Impact:** Complete bypass of every IP rate limit across login, OTP request/verify, password reset, Admin Studio login/forgot, checkout, PIN lookup, and support chat, plus forged IP addresses logged into `staff_sessions` and tamper-evident `audit_logs`.

#### [C3] Unencrypted `.env` Backups, CLI `mongodump --uri` Secret Exposure, & Historical Repo Secret Hygiene
- **Verified implementation:**
  - `deploy/backup/backup.sh:17` writes a **plaintext copy of `.env`** (`cp "$ENV_FILE" "$DEST/backend.env"`) into `/var/backups/aaharnest/<timestamp>` alongside database and storage archives (without GPG/age encryption in code).
  - `deploy/backup/backup.sh:15` passes `MONGO_URL` (containing DB username/password) as a CLI flag `mongodump --uri="$MONGO_URL"`, exposing database credentials in process tables (`ps`).
  - `deploy/backup/backup.sh:6` and `deploy/cron/aaharnest-cron.sh:8` default `AAHARNEST_ENV` to legacy `/home/aaharnest/app/backend/.env` if invoked outside `aaharnest-node.crontab`.
  - **Configuration / Historical Documentation Finding:** `DEPLOYMENT.md:228-234` and `MIGRATION_REPORT.md:70` explicitly document that an older project repository/history contained `.env` values and hardcoded test passwords requiring credential rotation and a clean private repository. (`git log` on current `staging` showed only `.env.example` in `.env*` history, so this specifically flags verifying full upstream repo/VPS history cleanliness & credential rotation.)

---

### High (P1)

#### [H1] Content Security Policy (CSP) Disabled Globally in Express and Omitted in Nginx
- **Verified implementation:**
  - `server/app.js:34-36` configures `helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false, ... })`.
  - `deploy/nginx/cloudpanel-node-vhost.conf:42-44` sets `X-Content-Type-Options`, `Referrer-Policy`, and `Strict-Transport-Security`, with **no `Content-Security-Policy`**, **no `Permissions-Policy`**, and **no `X-Frame-Options` on static/SPA routes** (only `/api/admin` and `/api/studio` receive `X-Frame-Options: DENY` in `server/routes/index.js:59-61`).
- **Impact:** Zero browser-enforced defense-in-depth against XSS (`script-src`, `object-src`, `base-uri`, `frame-ancestors`, `connect-src`). Because `an_csrf` is intentionally JS-readable (`httpOnly: false` in `csrf.js:35, 46`), and Admin Studio stores its synchronizer CSRF token in JS memory (`studioCsrf`), any XSS allows full authenticated state-changing actions and PII/cart/order exfiltration.

#### [H2] Admin Studio RBAC Boundary Gap: Customer PII Exposed to Roles Without `customers.view`
- **Verified implementation:**
  - `server/security/studio-auth.js:47-50` deliberately excludes `"customers.view"` from `customer_support` (`perms: ["dashboard.view", "support.manage", "chatbot.manage", "orders.view", "reviews.manage", "refunds.view"]`), and `server/routes/studio-orders.js:53-75` (`orderViewForStaff`) masks street address, mobile, and email unless `staffHasPerm(req.staff, "customers.view")`.
  - **Bypass:** `GET /api/studio/coins/customer` (`studio-orders.js:887-906`) authorizes `requirePerm("settings.manage", "support.manage")` and returns the full unmasked `users` document (`{ _id: 0, password_hash: 0 }`) under both `customer` and `user`, leaking unmasked email, phone, and profile metadata to `customer_support`.
  - Likewise, `GET /studio/tickets`, `GET /studio/tickets/:number` (`studio-care.js:203-246`), `GET /studio/chats`, and `GET /studio/chats/:id` (`studio-care.js:463-525`) expose full customer `email`, `phone`, `name` to `support.manage` / `chatbot.manage` without `customers.view` masking rules or explicit PII-access audit entries.

#### [H3] Unvalidated External Links (Stored `javascript:` XSS Risk), Ad-Hoc Admin Input Parsing, & Missing MFA Step-Up on High-Impact Studio Operations
- **Verified implementation:**
  - `server/routes/studio-orders.js:217-218` (`PUT /studio/orders/:orderNumber/shipment`) accepts arbitrary unvalidated `b.tracking_url` strings, and `frontend/src/pages/Account.jsx:219` renders `<a href={o.shipment.tracking_url} target="_blank" rel="noreferrer">Track parcel</a>`. A compromised `orders.manage` staff account or tampered DB entry can inject `javascript:...` stored XSS on the customer's Account Orders page. The same pattern appears in `frontend/src/studio/pages/GrowthAI.jsx:275` (`r.evidence_url`).
  - Unlike customer endpoints (`server/validators/schemas.js` Zod schemas), Admin Studio routes (`studio-catalog.js`, `studio-orders.js`, `studio-care.js`, `studio-cms.js`, `studio-auth.js`) perform manual field copying without schema `.strict()` validation (e.g., `PUT /admin/products/:slug` at `studio-catalog.js:152-154` copies raw nested types such as `images`, `nutrition`, `combo_items` and lacks finite-number bounds on `price`/`stock`).
  - `PUT /studio/coins/config`, `POST /studio/coins/adjust`, and `POST /studio/customers/mobile-reset` (`studio-orders.js:859-952`) alter store-wide loyalty liabilities, mint coins, and wipe verified mobile identity claims using only `settings.manage`, **without `requireStepUpMfa()`** (whereas refund approval/initiation require TOTP step-up).

#### [H4] Customer Account Enumeration Oracle (`/api/auth/check`), Deleted-Account Login Cookie Issuance, & Logout/Session Hygiene Gaps
- **Verified implementation:**
  - `POST /api/auth/check` (`server/routes/auth.js:46-65`) explicitly reveals `{ exists: Boolean(...), has_password: Boolean(...) }`, enabling scripted email enumeration against registered customer accounts.
  - `POST /api/auth/otp/verify` (`auth.js:179-190`) calls `userRepo.markLoginVerified(user, ...)` (`user-repo.js:62-74`), which **does not reject `account_status === "DELETED"`**, issues a valid `sessions` row + `an_session` & `an_csrf` cookies, merges guest cart, and returns HTTP 200 with `user`. `POST /api/auth/login` (`auth.js:208-219`) has the same gap (`reactivateIfPending` at `user-repo.js:76-83` ignores `"DELETED"`). While subsequent authenticated calls fail at `session.js:51`, login itself leaks credentials/OTP validity and creates an orphan session for a deleted user.
  - `POST /api/auth/otp/verify` does not revoke prior active customer sessions on OTP re-authentication.
  - `POST /api/auth/logout` (`auth.js:226`) only inspects `req.cookies?.an_session` — ignoring `Authorization: Bearer <token>` accepted by `server/middleware/auth.js:7-9` (`Bearer` sessions are not revoked by `/logout`).

#### [H5] Non-Atomic Mobile OTP Verification Race, Telemetry Leakage, & Weak Non-Prod Secret Fallbacks
- **Verified implementation:**
  - `POST /api/me/mobile/verify` (`server/routes/account.js:275-289`) performs a non-atomic `findOne({ user_id, used: false })` followed later by `updateOne({ _id: otp._id }, { $set: { used: true } })`, creating a race window where concurrent requests can validate/consume the same OTP or exceed `OTP_MAX_ATTEMPTS` before `attempts` increments (contrast with atomic `findOneAndUpdate` on email OTPs in `auth.js:169-176`).
  - `POST /api/me/mobile/request` (`account.js:258-262`) exposes `provider` and `live` flags in the customer response.
  - `server/security/otp.js:25` falls back to the hardcoded literal `"aaharnest-dev-otp-ephemeral"` when `OTP_SECRET` and `STUDIO_SECRET_KEY` are unset in non-production (`staging`/dev), and `server/config/env.js:55-65` does **not** fail closed at production startup if `OTP_SECRET`, `STUDIO_SECRET_KEY`, or `WEBHOOK_CRON_SECRET` are missing (they only fail on first use or accept no cron calls).

#### [H6] Known High-Severity Dependency Vulnerability (`zod < 4.6.6`)
- **Tested behavior / Dependency check:**
  - `npm audit --omit=dev` (backend root, `package-lock.json`) reports **1 High** severity vulnerability: `zod` (`^3.24.4` in both `package.json:30` and `frontend/package.json:61`), advisory `GHSA-mrhx-c7xc-m3w5` (CVSS `7.5`, `CWE-770`: memory exhaustion on oversized constrained collections; fix requires `zod >= 4.6.6`, major semver).
  - Running `npm audit` inside `frontend/` failed with `ENOLOCK` because `frontend/` manages dependencies via `yarn.lock` (`yarn 1.22.22`).

---

### Medium (P2)

#### [M1] Unthrottled Public Search & Quadratic CPU / Unbounded Collection Load (`server/routes/catalog.js:134-209`, `server/services/search-service.js`)
- `GET /api/search` and `GET /api/search/suggest` lack any `rateLimitMiddleware` guard.
- `catalog.js:172-185` loads all `PUBLISHED` `articles` and `recipes` via unbounded `.toArray()`, and triggers O(N*M) Levenshtein comparison (`didYouMean`) on zero-result queries, plus unauthenticated `search_logs` writes on every request.

#### [M2] Unauthenticated Infrastructure Telemetry on `/api/health` & Host-Header Trust on Preview Trust Marks
- `GET /api/health` (`server/routes/health.js:23-51`) is public and discloses `env` (`config.appEnv`), `runtime`, `db: config.dbName`, `transactions_supported`, `email.provider`, `email.configured`, `payments.razorpay_configured`, and `payments.live_allowed`.
- `GET /api/content/trust-marks` (`server/routes/support.js:169-177`) inspects spoofable `x-forwarded-host` / `host` headers in non-production to toggle `preview` mode (`config.isProd` blocks this in production).

#### [M3] Missing `no-store` Cache Directives on Support PII Routes & Unsanitized Invoice `Content-Disposition`
- `server/routes/index.js:48-55` applies `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow` to `/auth`, `/me`, `/cart`, `/orders`, `/admin`, `/studio`, **omitting `/support`** (`GET /api/support/chat/:id` and `GET /api/support/tickets/:number` return customer email/phone/transcript without `no-store`).
- `checkout.js:338` and `studio-orders.js:344` interpolate `invoiceNo` directly into `Content-Disposition: attachment; filename="${invoiceNo}.pdf"` without sanitizing quotes/control chars (unlike `studio-cms.js:1123`).

#### [M4] Unvalidated Guest Cart Cookie Keys (`server/routes/cart.js:25-34`, `server/routes/auth.js:41-44`)
- Accepts any arbitrary string in `an_cart` or legacy `an_guest` cookie verbatim as MongoDB key `guest:${guestId}` without UUID format verification, allowing crafted cookies to read/mutate or merge predictable guest carts.

#### [M5] In-Memory Rate-Limiter Limitations, Non-Unique Customer `sessions.token_hash` Index, & Shared `auth_otps` State
- `server/security/rate-limit.js:1-34` uses a single-process in-memory `Map` capped at `20000` keys with `prune()` only purging entries >1h old (lost on restart, vulnerable to bucket saturation under high-cardinality IP spray).
- `server/db.js:77` creates `sessions.token_hash` as non-unique (`opts: {}`), unlike `staff_sessions.token_hash` (`unique: true` at `L139`).
- `server/routes/auth.js:96, 267` calls `deleteMany({ email })` without scoping to `purpose` (`"login"` vs `"reset"`), allowing login OTP requests to invalidate active reset OTPs and vice versa.

#### [M6] Customer Address Drafts in `sessionStorage` & Nginx Edge Hardening Gaps
- `frontend/src/pages/Checkout.jsx:42-53` persists full recipient name, mobile, street address, city, state, and PIN in `sessionStorage["an_checkout_draft"]` and does not clear it on logout/expiry (only after order placement).
- `deploy/nginx/cloudpanel-node-vhost.conf` lacks Nginx `limit_req_zone` / `limit_conn`, explicit `/robots.txt` + `/ads.txt` proxy locations (`DEPLOYMENT.md` assumes static `robots.txt` alongside API dynamic `/robots.txt`), and relies on static asset fallback hygiene.

---

### Low (P3)

#### [L1] Legacy Python `backend/` Tree & Ops Runbook Drift (`backend/`, `DEPLOYMENT.md`, `deploy/cron/aaharnest-cron.sh`, `deploy/nginx/cloudpanel-vhost-snippets.conf`)
- Legacy Python `backend/` files and `uvicorn` (port `8001`) instructions remain in `DEPLOYMENT.md`, `deploy/cron/aaharnest-cron.sh`, and `deploy/backup/backup.sh` defaults alongside the active Node runtime (`aaharnest-node.service`, port `3000`).

#### [L2] Sensitive Account Actions Lack Fresh Re-Auth & Unconditional `sameSite=none` When CORS Configured
- `POST /api/me/delete` (`server/routes/account.js:315-324`) schedules account deletion using only the active session cookie without password or OTP step-up verification.
- `server/security/csrf.js:18-22` switches customer cookies to `sameSite: "none"` whenever `CORS_ORIGINS` is populated on HTTPS, weakening same-site cookie protections even in the recommended same-origin `/api` CloudPanel setup (`DEPLOYMENT.md:17-22`).

#### [L3] Unbounded Admin Exports/Dashboard Queries & Customer Security Notification Gaps
- `GET /studio/orders/export.csv` (`studio-orders.js:148`), `GET /studio/dashboard` (`studio-care.js:93-96, 159`), and `GET /studio/content/:kind` (`studio-cms.js:558`) load full collections with `.toArray()` and zero `.limit()` or streaming cursor.
- Mobile verification (`account.js:305`), customer account deletion requests (`account.js:315`), and password resets (`auth.js:341`) do not send customer alert emails or persist security-event trails.

#### [L4] Missing Automated Frontend `yarn audit` & CI Security Pipeline Checks
- Zero `.github/workflows/` CI files exist in tracked git (`frontend/` relies on `yarn.lock` with manual `resolutions`, untestable via `npm audit`).

---

## 5. Controls Verified as Strong

- **Password & OTP Hashing (`server/security/password.js`, `server/security/otp.js`):** Argon2id PHC (`m=65536, t=3, p=4`) for user/staff passwords and email OTPs; `crypto.randomInt(0, 1_000_000)` for 6-digit OTPs; atomic single-use `findOneAndUpdate` on customer email login and password-reset OTPs (`auth.js:169-176, 330-337`).
- **Admin Studio Architecture (`server/security/studio-auth.js`, `server/routes/studio-auth.js`, `server/scripts/provision-super-admin.js`):** Separate `staff` collection, 12-char password complexity rules, lockout after 5 failures (15 min), mandatory TOTP MFA with AES-256-GCM encryption + single-use recovery codes, step-up MFA and dual-approval threshold on financial refunds, CLI-only Super Admin provisioning, and SHA-256 hash-chained `audit_logs` via CAS compare-and-set.
- **Checkout, Payments, & Accounting Integrity (`server/services/checkout-service.js`, `razorpay-service.js`, `loyalty-service.js`):** Server-side catalog & deal price calculation, MongoDB multi-document transaction enforcement (fails closed if standalone), atomic stock/deal-stock decrement, Razorpay HMAC-SHA256 payment + webhook signature verification with `timingSafeEqual`, INR + paise exact amount validation, `webhook_events` replay deduplication, idempotent refund `INITIATING`/`RECONCILE` state machine, and GST/FSSAI/HSN-gated invoices.
- **Uploads & Local Storage (`server/security/upload.js`, `server/routes/studio-catalog.js:1319-1341`, `studio-cms.js:1026-1134`):** Magic-byte + MIME + extension cross-checks (`JPEG`, `PNG`, `WEBP`, `PDF`), `safeJoinWithin` + `realpathSync` traversal checks, `/api/files/*` explicitly rejects `private` paths, compliance documents served exclusively to authenticated `documents.manage` staff with `no-store` & `X-Content-Type-Options: nosniff`.
- **Database Environment Isolation (`server/db.js`, `server/scripts/seed.js`):** Strict `validateDatabaseTarget()` prevents test/staging/production cross-database connection; staging seed script aborts post-connect if not `aaharnest_staging`.

---

## 6. Automated & Manual Verification Summary

| Check | Outcome | Notes |
|---|---|---|
| `npm run test:unit` (10 suites) | **76 pass, 0 fail, 0 skipped** | Executed read-only in this session against mock-DB (`server/tests/helpers/mock-db.js`) |
| `npm audit --omit=dev` (backend root) | **1 High (`zod < 4.6.6`)** | `GHSA-mrhx-c7xc-m3w5` (CVSS 7.5); 0 info/low/moderate/critical |
| `npm audit --omit=dev` (`frontend/`) | **Not completed (`ENOLOCK`)** | `frontend/` uses `yarn.lock` (`yarn 1.22.22`) |
| Live DB / VPS Nginx / `.env` Inspection | **Not verified (external/prohibited in Phase 0)** | `.env` never read; VPS firewall, MongoDB auth, Cloudflare, backups are unverified external controls |
