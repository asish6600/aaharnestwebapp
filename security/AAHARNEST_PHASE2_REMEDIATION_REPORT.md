# AaharNest — Phase 2 High (P1) Security Remediation Report

- **Workspace:** `C:\Users\sahoo\antigravity\aaharnest-web`
- **Branch / Baseline Commit:** `staging` @ `1b1f2ed33b7f8f070691780c904a98d401e0c67c` (`origin/staging` synchronized; `main` unchanged @ `3f8cb534f5fa145794e1336fe5582d3baab934da`)
- **Authorized Scope:** Security Phase 2 High (`P1`) findings **`H1`–`H6`**. No `P2`/`P3` scope implemented, no `.env` values or live credentials modified, no database seeds/mutations executed, no mobile repository changes, no production deployment, and no Git commit/push.

---

## 1. Original Findings & Implemented Controls

### H1 — Missing Content Security Policy (CSP)
- **Original Risk:** `server/app.js` explicitly disabled Helmet CSP (`contentSecurityPolicy: false`), and `deploy/nginx/cloudpanel-node-vhost.conf` emitted no `Content-Security-Policy` header, leaving both Storefront and Admin Studio without browser script/frame/connect execution guardrails. `frontend/public/index.html` also included an inline `<script>` snippet.
- **Remediation Implemented:**
  - Created `server/security/csp.js` exporting `STOREFRONT_DIRECTIVES`, `STUDIO_DIRECTIVES`, `isStudioPath()`, `buildCspPolicy()`, and `createCspMiddleware({ config })`, wired directly in `server/app.js`.
  - Relocated the `PerformanceServerTiming` `error` listener from `frontend/public/index.html` to `frontend/src/index.js` so `frontend/build/index.html` has **zero** inline executable `<script>` tags, eliminating any need for `'unsafe-inline'`, `'unsafe-eval'`, or script hashes in `script-src`.
  - Applied strict Admin Studio policy (`script-src 'self'`, `frame-ancestors 'none'`, `frame-src 'none'`, `connect-src 'self'`) for `/studio*`, `/api/studio*`, `/api/admin*`, and `admin.*` hosts (evaluated via Express `req.hostname` so untrusted proxies cannot spoof `X-Forwarded-Host`).
  - Added `CSP_REPORT_ONLY` (`config.cspReportOnly`) toggle in `server/config/env.js` and aligned `deploy/nginx/cloudpanel-node-vhost.conf` server and `location = /index.html` headers. (Detailed origin inventory & justified `style-src 'unsafe-inline'` exception documented in `security/AAHARNEST_CSP_VALIDATION_REPORT.md`.)

### H2 — Admin Studio Customer PII Exposure (`customer_support` / Least Privilege)
- **Original Risk:** `GET /api/studio/coins/customer` allowed `support.manage` roles to retrieve an unmasked `users` document (`{ ...user }` including email, phone, addresses). `GET /api/studio/tickets`, `GET /api/studio/tickets/:number`, `PATCH /api/studio/tickets/:number`, `GET /api/studio/chats`, `GET /api/studio/chats/:id`, `POST /api/studio/chats/:id/escalate`, and `PATCH /api/studio/chats/:id/escalation` returned raw customer `email` and `phone` regardless of `customers.view` permission and permitted email-based `?q=` search probing.
- **Remediation Implemented:**
  - Created shared redaction helpers in `server/security/studio-redact.js` (`maskEmail`, `maskPhone`, `ticketViewForStaff`, `chatViewForStaff`, `coinCustomerViewForStaff`) and deduplicated `studio-orders.js` masking helpers.
  - Enforced `staffHasPerm(req.staff, "customers.view")` checks on all Coins, Ticket, and Chat Studio routes:
    - When caller lacks `customers.view` (e.g., `customer_support`), responses mask customer `email` (`ab•••@domain`), mask `mobile`/`phone` (`••••••1234`), set `pii_masked: true`, project only minimal non-address user attributes in `coins/customer`, omit duplicate raw `user` objects, and exclude raw email fields from `?q=` search filters so email probing cannot succeed.
    - Legitimate `customer_support` workflows (triaging tickets, replying to tickets server-side via DB email, reviewing chat transcripts, escalating chats, and checking customer coin balances/transactions) remain fully operational.
  - Updated `frontend/src/studio/pages/Care.jsx` to show the role-masking indicator alongside `Orders.jsx`.

### H3 — Stored-Link XSS, Missing Studio Zod Validation & Missing Step-Up MFA
- **Original Risk:** Shipment `tracking_url` (`server/routes/studio-orders.js`) and external links rendered in `Account.jsx` and `GrowthAI.jsx` accepted unvalidated URI schemes (`javascript:`, `data:`, `vbscript:`). High-risk Admin Studio mutations relied on ad-hoc `req.body` extraction instead of strict Zod validation, and `CoinsAdmin` config/adjustment/mobile-reset endpoints (`PUT /studio/coins/config`, `POST /studio/coins/adjust`, `POST /studio/customers/mobile-reset`) lacked TOTP step-up MFA enforcement.
- **Remediation Implemented:**
  - Created `server/validators/studio-schemas.js` with `validateSafeUrl()` / `safeUrlField()` enforcing explicit `http://` or `https://` protocol, non-empty hostname, no embedded credentials, and no control/whitespace characters (`allowRelative: true` reserved solely for internal `/api/files/...` or `/images/...` paths on product/campaign images).
  - Created `frontend/src/lib/url.js` (`safeExternalHref()`) and guarded rendered anchor `href` targets in `frontend/src/pages/Account.jsx` (`tracking_url`) and `frontend/src/studio/pages/GrowthAI.jsx` (`evidence_url`) with `rel="noopener noreferrer"`.
  - Applied strict `.strict()` Zod schemas (`shipmentUpdateSchema`, `coinsConfigSchema`, `coinsAdjustSchema`, `mobileResetSchema`, `refundCreateSchema`, `refundActionSchema`, `studioLoginSchema`, `staffCreateSchema`, `staffPatchSchema`, `ticketPatchSchema`, `ticketReplySchema`, `chatEscalateSchema`, `chatEscalationPatchSchema`) across `studio-orders.js`, `studio-auth.js`, and `studio-care.js`, plus URL checks on `studio-catalog.js` and `studio-cms.js`.
  - Added `studioSec.requireStepUpMfa(...)` enforcement to `PUT /studio/coins/config`, `POST /studio/coins/adjust`, and `POST /studio/customers/mobile-reset` in `server/routes/studio-orders.js`, and wired `<ConfirmDialog stepUp ...>` in `frontend/src/studio/pages/CoinsAdmin.jsx` (and explicit payload keys without object spread).

### H4 — Account Enumeration (`/api/auth/check`), `DELETED` Lifecycle, OTP Session Rotation & Logout
- **Original Risk:** `POST /api/auth/check` leaked account existence and password state (`{ exists, has_password }`), and `AuthForm.jsx` exposed `newUser` UI branching. `POST /api/auth/login`, `/otp/verify`, and `/password/reset` did not consistently block `account_status === "DELETED"` before issuing/mutating account state. `POST /api/auth/otp/verify` left older session tokens active, and `POST /api/auth/logout` only inspected `an_session` cookies, leaving Bearer tokens active.
- **Remediation Implemented:**
  - Updated `POST /api/auth/check` in `server/routes/auth.js` to return a uniform, backward-compatible, non-enumerating response (`{ ok: true, mode: "otp", exists: false, has_password: false }`) without querying or branching on account existence. Updated `frontend/src/components/AuthForm.jsx` to route smoothly via email OTP with optional name entry and a `"Use password instead"` switch so login, password reset, and registration all function with zero enumeration oracle.
  - Enforced explicit `account_status === "DELETED"` rejection (`403`) in `POST /api/auth/login` (after password verification), `POST /api/auth/otp/verify`, and `POST /api/auth/password/reset` prior to session/cookie issuance or password updates, and added defense-in-depth guards in `server/repositories/user-repo.js` (`markLoginVerified`, `reactivateIfPending`).
  - Added `await sessionService.revokeAllSessions(user.id)` on existing-user OTP login in `POST /api/auth/otp/verify` so prior sessions rotate cleanly.
  - Updated `POST /api/auth/logout` to extract and revoke both `an_session` cookies and `Authorization: Bearer <token>` credentials, while preserving independent simultaneous sessions across password logins.

### H5 — Mobile OTP Atomicity, Provider Disclosure & Secret Hygiene
- **Original Risk:** `POST /api/me/mobile/verify` read `{ used: false }` and updated `{ $set: { used: true } }` non-atomically, creating a single-use verification race condition. `POST /api/me/mobile/request` returned `provider` and `live` configuration flags. `server/config/env.js` did not require `OTP_SECRET`, `STUDIO_SECRET_KEY`, or `WEBHOOK_CRON_SECRET` at production startup, and `server/security/otp.js` fell back to hardcoded static string `"aaharnest-dev-otp-ephemeral"`.
- **Remediation Implemented:**
  - Replaced non-atomic update in `POST /api/me/mobile/verify` (`server/routes/account.js`) with atomic `findOneAndUpdate({ _id: otp._id, used: false, attempts: { $lt: OTP_MAX_ATTEMPTS } }, { $set: { used: true, consumed_at: ... } }, { returnDocument: "after" })`, atomic wrong-attempt counter increment, cleanup of sibling unused OTPs, and conditional user update (`mobile_verified: { $ne: true }`).
  - Removed `provider` and `live` from `POST /api/me/mobile/request` JSON response (and removed dead legacy `sent.dev_code` UI block in `frontend/src/components/account/CoinsAndMobile.jsx`).
  - Enforced non-empty, non-placeholder (`!/CHANGE_ME/i`) startup validation for `OTP_SECRET`, `STUDIO_SECRET_KEY`, and `WEBHOOK_CRON_SECRET` when `isProd === true` in `server/config/env.js`. Fixed `server/scripts/seed.js` (`runSeed`) to abort on `APP_ENV="production"` prior to `loadConfig()` so staging safety guards remain fail-fast.
  - Eliminated `"aaharnest-dev-otp-ephemeral"` in `server/security/otp.js`, replacing non-prod fallback with per-process CSPRNG `crypto.randomBytes(32).toString("hex")`.

### H6 — Zod Memory Exhaustion Advisory (`GHSA-mrhx-c7xc-m3w5`)
- **Original Risk:** Both root backend (`package.json` / `package-lock.json`) and frontend (`frontend/package.json` / `frontend/yarn.lock`) resolved `zod@3.24.4`, vulnerable to `GHSA-mrhx-c7xc-m3w5` (`< 4.6.6`, High `7.5`).
- **Remediation Implemented:**
  - Verified npm/yarn advisories and schema compatibility (`server/validators/schemas.js` `emailField` `{ error: ... }` + exports; `server/validators/studio-schemas.js`), upgraded both dependency trees cleanly to exact **`zod@4.6.7`**, regenerated `package-lock.json` and `frontend/yarn.lock`, and verified zero remaining vulnerabilities in `npm audit --json` and zero `zod` advisories in `yarn audit --json`. (Full details in `security/AAHARNEST_DEPENDENCY_SECURITY_REPORT.md`.)

---

## 2. Control Status Summary

| Finding | Implemented | Tested (Automated) | Externally Verified / Pending |
| :--- | :--- | :--- | :--- |
| **H1 (CSP)** | Yes (`server/security/csp.js`, `app.js`, `env.js`, `index.html`/`index.js`, Nginx) | Yes (`phase2-p1-security.test.js`, `yarn build`, `qa-assets.test.js`) | Pending live staging browser validation with live Razorpay/GA4/GTM/Maps |
| **H2 (Studio PII RBAC)** | Yes (`studio-redact.js`, `studio-orders.js`, `studio-care.js`, `Care.jsx`) | Yes (positive/negative RBAC & workflow tests in `phase2-p1-security.test.js` & `phase4-studio.test.js`) | N/A |
| **H3 (XSS URLs, Zod, Step-Up MFA)** | Yes (`studio-schemas.js`, `url.js`, `Account.jsx`, `GrowthAI.jsx`, `CoinsAdmin.jsx`, Studio routes) | Yes (`phase2-p1-security.test.js`, `phase4-studio.test.js`) | N/A |
| **H4 (Auth Check, Deleted, Sessions)** | Yes (`auth.js`, `user-repo.js`, `AuthForm.jsx`) | Yes (`phase2-p1-security.test.js`, `api-and-checkout.test.js`) | N/A |
| **H5 (Mobile OTP & Secrets)** | Yes (`account.js`, `CoinsAndMobile.jsx`, `otp.js`, `env.js`, `seed.js`) | Yes (`phase2-p1-security.test.js`, `seed-guard.test.js`, `security.test.js`) | Ensure CloudPanel `.env` sets strong `OTP_SECRET`, `STUDIO_SECRET_KEY`, `WEBHOOK_CRON_SECRET` before production rollout |
| **H6 (`zod` Advisory)** | Yes (`package.json`, `package-lock.json`, `frontend/package.json`, `frontend/yarn.lock` @ `4.6.7`) | Yes (`npm audit`, `yarn audit`, Zod schema checks, full unit suite) | Pre-existing CRA/dev/frontend transitive advisories outside `zod` tracked separately |
