# AaharNest — Application & Customer Data Threat Model (Phase 0)

- **Baseline:** Node.js + Express (`server/`) + React SPA (`frontend/`) + MongoDB (`server/db.js`) + CloudPanel Nginx/systemd (`deploy/`) at commit `846a6faca45efe7aa74abecfb3063ac21542a343` (`staging`).

---

## 1. Threat Actors

| Actor | Capability / Access | Primary Motivation |
|---|---|---|
| **External Unauthenticated Attacker** | Full internet access to storefront SPA, `/api/*`, `api.aaharnest.com` webhooks | Credential stuffing, OTP brute force, PII scraping, cart/order fraud, availability DoS |
| **Compromised Customer Account / Malicious Buyer** | Authenticated `an_session` cookie or CSRF token | Accessing other customers' PII/orders/chats, price/stock/coin manipulation, payment/refund abuse |
| **Compromised or Rogue Staff Account** | Authenticated `an_studio` session + role permissions (e.g. `customer_support`, `orders.manage`) | Horizontal PII exfiltration beyond assigned RBAC scope, stored XSS targeting customers/admins, fraudulent refunds/coin minting |
| **Supply-Chain / Third-Party Script Attacker** | Malicious browser tag, compromised npm/Yarn dependency, stolen/forged webhook or external provider key | Client-side skimming/XSS (no CSP), token theft, memory exhaustion (`zod`), fake payment confirmation |
| **Infrastructure / Backup Access Attacker** | Compromised backup storage (`rclone`/VPS disk snapshot), process listing on shared VPS, historical Git exposure | Extracting `.env` credentials (`MONGO_URL`, `RAZORPAY_*`, `STUDIO_SECRET_KEY`, `RESEND_API_KEY`) to decrypt TOTP secrets & forge/dump DB |

---

## 2. Trust Boundaries

1. **TB-1 — Internet Client ↔ CloudPanel Nginx / Cloudflare Edge:** Untrusted HTTP headers (`X-Forwarded-For`, `Host`, `X-Forwarded-Host`, cookies, query strings, multipart bodies).
2. **TB-2 — CloudPanel Nginx ↔ Express API (`127.0.0.1:3000`):** Internal loop; relies on `TRUSTED_PROXY_HOPS` and Nginx `/api/cron/` deny rules.
3. **TB-3 — Public Storefront API ↔ Authenticated Customer API (`/me/*`, `/orders/*`, `/payments/*`):** Enforces `an_session` (`SESSION_COOKIE` or `Bearer`) + double-submit `X-CSRF-Token`.
4. **TB-4 — Customer Auth ↔ Unauthenticated Support Endpoints (`/api/support/chat/:id`):** **Broken boundary (`C1`)** — chats containing authenticated customer `user_id` + order numbers are accessible anonymously via chat UUID.
5. **TB-5 — Customer Realm ↔ Admin Studio (`/studio/*`, `/admin/*`):** Enforces separate `staff` credentials, mandatory TOTP MFA, in-memory `X-Studio-CSRF`, and role permissions — **partially weakened by `H2` (unmasked PII in coins/support endpoints) and `H3` (unvalidated URLs / missing step-up MFA)**.
6. **TB-6 — API Server ↔ External Providers & MongoDB:** Outbound calls to Razorpay, Resend, SMS provider, India Post PIN API (`api.postalpincode.in`), MongoDB replica set, local disk (`server/storage/`).
7. **TB-7 — Browser Origin ↔ Third-Party Analytics/Checkout Scripts:** Google Tag Manager / Analytics / AdSense / Razorpay checkout.js loaded directly in the same origin without CSP (`H1`).

---

## 3. STRIDE Analysis & Key Attack Paths

| ID | STRIDE Category | Target Component | Attack Path / Scenario | Severity | Linked Audit Finding |
|---|---|---|---|---|---|
| **T1** | **Information Disclosure / Tampering** | `/api/support/chat/:id` & `/message` | Attacker retrieves or guesses a `chatId` (or harvests it from shared-browser `localStorage` / XSS) and anonymously reads full transcript, customer name/email/phone, order number/status, and injects fake messages generating support tickets/emails. | **Critical** | `C1` |
| **T2** | **Spoofing / Elevation / Repudiation** | `server/security/rate-limit.js:clientIp()` | Attacker rotates `X-Forwarded-For: <random_ip>` headers through CloudPanel Nginx; `clientIp()` selects index `fwd.length - (trustedProxyHops + 1)` which hits the spoofed header, bypassing login/OTP/password-reset/PIN/chat rate limits and poisoning Studio `audit_logs` IPs. | **Critical** | `C2` |
| **T3** | **Information Disclosure** | `deploy/backup/backup.sh` & historical `.env` | Attacker with backup read access or historical git snapshot obtains plaintext `.env` (`backend.env`), including `STUDIO_SECRET_KEY` (allowing offline decryption of `staff.mfa_secret_enc`), `MONGO_URL`, `RAZORPAY_KEY_SECRET`, and `WEBHOOK_CRON_SECRET`. | **Critical** | `C3` |
| **T4** | **Tampering / Spoofing (XSS → Account Takeover)** | Storefront & Studio Browser (`App.js`, `Account.jsx`, `GrowthAI.jsx`) | Any XSS sink (including `javascript:` stored in `tracking_url` or `evidence_url`) executes unimpeded because `CSP` is disabled (`server/app.js:34`, Nginx). Script reads JS-accessible `an_csrf` / captures `studioCsrf` to perform customer purchases/deletions or Admin Studio staff/refund mutations. | **High** | `H1`, `H3` |
| **T5** | **Elevation of Privilege / Info Disclosure** | `/api/studio/coins/customer`, `/studio/tickets`, `/studio/chats` | A compromised `customer_support` staff account (explicitly denied `customers.view`) queries `/studio/coins/customer?email=...` and receives full customer PII (`users` doc), bypassing `orderViewForStaff` masking. | **High** | `H2` |
| **T6** | **Spoofing / Brute Force / Privacy** | `/api/auth/check`, `/api/me/mobile/verify`, `otp.js` | Scripted harvester probes `/api/auth/check` to enumerate registered customer emails & password accounts. Authenticated user races concurrent `/me/mobile/verify` calls before non-atomic `used: true` commits. | **High** | `H4`, `H5` |
| **T7** | **Denial of Service** | `/api/search`, `/studio/orders/export.csv`, `zod` | Unauthenticated flood of `/api/search` triggers full `articles`/`recipes` scans + quadratic Levenshtein passes and fills `search_logs` & rate-limiter buckets (`>20k`); crafted inputs target `zod < 4.6.6` memory exhaustion (`GHSA-mrhx-c7xc-m3w5`). | **High / Medium** | `H6`, `M1`, `M5` |
| **T8** | **Repudiation / Lateral Misconfiguration** | `/api/cron/*`, legacy `backend/`, `/api/health` | Unauthenticated `/api/health` gives attackers exact `appEnv`, `dbName`, payment mode (`live_allowed`), and email config state for reconnaissance. Operator running `backup.sh` or `aaharnest-cron.sh` manually without `AAHARNEST_ENV` hits stale `/home/aaharnest/app/backend/.env` instead of `/home/aaharnest/app/.env`. | **Medium / Low** | `M2`, `L1` |

---

## 4. Abuse-Case Checklist & Current Mitigations

- **Price / Discount / Stock Tampering:** Mitigated — `checkout-service.js` recalculates catalog prices, deals, GST/shipping, and decrements stock & deal caps inside MongoDB transactions.
- **Webhook Forgery / Replay:** Mitigated — `checkout.js` + `razorpay-service.js` verify HMAC-SHA256 with `timingSafeEqual` over `rawBody`, reject non-INR or amount mismatches, and deduplicate via `webhook_events` unique insert.
- **Double Refunds / Self-Approval:** Mitigated — `studio-orders.js` uses atomic `INITIATING` locks, idempotency keys, dual approval above threshold, and TOTP step-up on refund approve/initiate/record_payout (gaps remain on coin adjustments & mobile resets: `H3`).
- **Deleted Account Access:** Partially mitigated — `session.js` blocks `DELETED` users cleanly, **but** `/api/auth/login` and `/api/auth/otp/verify` still create/set session cookies on `DELETED` accounts (`H4`).
- **Path Traversal / Malicious Upload:** Strongly mitigated — `upload.js` enforces magic bytes + MIME + ext, `safeJoinWithin` + `realpathSync`, and `/files/` blocks `private/`.
