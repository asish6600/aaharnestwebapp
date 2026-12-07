# AaharNest — Phase 2 High (P1) Security Test Report

- **Workspace:** `C:\Users\sahoo\antigravity\aaharnest-web`
- **Branch / Baseline:** `staging` @ `1b1f2ed33b7f8f070691780c904a98d401e0c67c` (`main` unchanged @ `3f8cb534f5fa145794e1336fe5582d3baab934da`)
- **Independent Review Outcome:** **`SAFE TO COMMIT`** (read-only audit by Security Phase 2 Independent Reviewer across `phase2_working_tree.diff`, new source/test files, and Phase 2 reports)

---

## 1. Test & Verification Ledger

| Suite / Command | Scope Covered | Result | Details |
| :--- | :--- | :--- | :--- |
| **`npm run lint`** | 29 server JS entrypoints, routes, security helpers, validators, services, scripts (`node --check`) | **PASS** (`exit 0`) | Zero syntax errors |
| **11 Backend Unit Suites (`node --test ...`)** | `catalog-logic.test.js`, `security.test.js`, `phase1-p0-security.test.js`, `phase2-p1-security.test.js`, `api-and-checkout.test.js`, `seed-guard.test.js`, `phase3-transactions.test.js`, `phase4-studio.test.js`, `p2-cms-compliance.test.js`, `p3-seo.test.js`, `p3-seo-ssr.test.js` | **PASS** (`79 / 79`, `fail: 0`, `34.8s`) | Covers H1–H6 regressions + full Phase 1–4, P2 CMS/compliance, and P3 SEO SSR/structured data parity |
| **`server/tests/qa-assets.test.js` (filtered fast subset)** | `--test-name-pattern="^(QA-01|P0 safety|P0 brand photo assets)"` (`4` of `5` tests) | **PASS** (`4 / 4`, `fail: 0`, `1.65s`) | Note: 5th test (`P0 brand photo importer populates 112 SKUs...`, bulk Sharp WebP/AVIF derivative encoding across 112 images) exceeded 180s+ Windows CPU time limits in `test:unit` / standalone runs (`task-5198` canceled at `3m06s`); untouched by Phase 2 code changes |
| **`npm run build:frontend`** | `yarn --cwd frontend build` (`gen-robots.js` + `craco build`) | **PASS** (`exit 0`, `35.94s`) | Compiled cleanly; `frontend/build/index.html` confirmed free of inline executable `<script>` tags |
| **`yarn --cwd frontend test --watchAll=false --passWithNoTests`** | Frontend Jest/CRA test runner | **PASS (0 Jest specs)** (`exit 0`, `2.98s`) | `"No tests found, exiting with code 0"`; frontend `safeExternalHref` (`frontend/src/lib/url.js`) directly exercised in Node (`phase2-p1-security.test.js`) |
| **`npm audit --json` (root backend)** | Backend production + dev tree | **PASS** (`0` vulnerabilities across `161` packages) | `zod@4.6.7` resolves `GHSA-mrhx-c7xc-m3w5` |
| **`yarn audit --groups dependencies --json` (`frontend/`)** | Frontend dependencies (`zod` check) | **PASS for `zod` (`GHSA-mrhx-c7xc-m3w5`)** | Zero `zod` advisories remain; pre-existing CRA/webpack/`axios`/`react-router` advisories (`10 critical`, `52 high`, `33 moderate`, `8 low`) remain outside Phase 2 `H6` scope |
| **`git diff --check`** | All modified tracked files | **PASS** (`exit 0`) | Zero whitespace/conflict marker errors |
| **`npm run test:db` / Live browser E2E** | Live MongoDB integration & live Chrome DevTools against CloudPanel Nginx | **Not executed** | No staging DB mutations or staging deployments authorized in this task |

---

## 2. Phase 2 Regression Coverage (`server/tests/phase2-p1-security.test.js`)

| Test Case | Finding | Behaviors Verified |
| :--- | :--- | :--- |
| **`H1: Content Security Policy...`** | H1 | Built `frontend/build/index.html` contains `0` inline executable scripts; Storefront emits enforced CSP with explicit Razorpay/GA4/GTM/AdSense/Maps/Fonts origins, zero `'unsafe-eval'`, zero `'unsafe-inline'` in `script-src`, zero wildcards `*`, `object-src 'none'`, `base-uri 'self'`, `upgrade-insecure-requests` (prod only); `/studio` & `Host: admin.aaharnest.com` emit stricter `frame-ancestors 'none'` + `frame-src 'none'` + `script-src 'self'`; `CSP_REPORT_ONLY=true` toggles `Content-Security-Policy-Report-Only`; `deploy/nginx/cloudpanel-node-vhost.conf` includes aligned CSP |
| **`H2: RBAC masks customer PII...`** | H2 | `product_manager` denied (`403`) on `/studio/tickets`, `/studio/chats`, `/studio/coins/customer`; `customer_support` (`support.manage`, `chatbot.manage`, no `customers.view`) gets `pii_masked: true` with masked email/phone, omitted raw `user`/addresses in `coins/customer`, blocked `?q=<email>` search oracle, while retaining `POST /admin/tickets/:number/reply` capability; `super_admin` (`customers.view`) receives unmasked PII (`pii_masked: false`) |
| **`H3: Rejects unsafe XSS URLs...`** | H3 | `safeExternalHref` & `validateSafeUrl` block `javascript:`, `data:`, `vbscript:`, `//evil.example`, credentials in URLs; shipment `tracking_url` + product/campaign image URLs reject XSS (`400`); `.strict()` Zod schemas reject extra keys on shipment/coins/staff endpoints; `PUT /studio/coins/config`, `POST /studio/coins/adjust`, and `POST /studio/customers/mobile-reset` deny missing/invalid/replayed TOTP (`403`) and accept fresh valid TOTP (`200`) |
| **`H4: Non-enumerating /auth/check...`** | H4 | `POST /api/auth/check` emits uniform `{ ok: true, mode: "otp", exists: false, has_password: false }` across non-existent, password, OTP-only, and deleted users; `DELETED` account rejected (`403`) across `/login`, `/otp/verify`, `/password/reset` with zero session rows or cookies created; simultaneous sessions (`tok1`, `tok2`) remain independent under Bearer `POST /api/auth/logout` on `tok1`; `POST /api/auth/otp/verify` rotates prior sessions |
| **`H5 & H6: Atomic single-use mobile OTP...`** | H5, H6 | `zod@4.6.7` (`>= 4.6.6`) loaded at runtime; `loadConfig({ APP_ENV: "production" })` rejects missing `OTP_SECRET`, `STUDIO_SECRET_KEY`, `WEBHOOK_CRON_SECRET`; `server/security/otp.js` eliminates static `"aaharnest-dev-otp-ephemeral"` fallback; `POST /api/me/mobile/request` omits `provider`, `live`, `dev_code`; `5` parallel `POST /api/me/mobile/verify` calls produce strictly `1` `200` and `4` non-`200` with `1` `mobile_claims` row |

*(Also updated `server/tests/phase4-studio.test.js:645-734` to supply valid TOTP `mfa_code` values alongside a negative `403` step-up assertion for `super1@aaharnest.com` on `/api/studio/coins/adjust` and `/api/studio/customers/mobile-reset`, and updated simulated production test configs in `p3-seo.test.js`, `p3-seo-ssr.test.js`, and `seed-guard.test.js`.)*
