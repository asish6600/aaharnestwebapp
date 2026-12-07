# AaharNest — Staging Content Security Policy (CSP) Validation Plan

**Target Baseline:** `staging` (`8fb6ea7b58096c58a59f387448352bc791ebd4de`)
**Express CSP Implementation:** `server/security/csp.js`, `server/app.js`
**Nginx Template:** `deploy/nginx/cloudpanel-node-vhost.conf`
**Prior Artifact Reference:** `security/AAHARNEST_CSP_VALIDATION_REPORT.md`
**Execution Status:** `Not tested` in live staging browser (`Requires manual operator action`)

---

## 1. Objective & Architecture Parity Rules

Verify that AaharNest's two distinct CSP profiles operate without breaking legitimate user/staff workflows or relaxing XSS protections:

1. **Storefront Profile (`STOREFRONT_DIRECTIVES`):**
   - `default-src 'self'`; `base-uri 'self'`; `object-src 'none'`; `script-src-attr 'none'`; `frame-ancestors 'self'`; `worker-src 'self' blob:`; `manifest-src 'self'`.
   - `script-src` omits `'unsafe-inline'` and explicitly lists `'self'`, Razorpay (`https://checkout.razorpay.com`), Google Tag Manager (`https://www.googletagmanager.com`), AdSense (`https://pagead2.googlesyndication.com`, `https://googleads.g.doubleclick.net`, `https://tpc.googlesyndication.com`), Maps (`https://maps.googleapis.com`), and Google (`https://www.google.com`, `https://www.gstatic.com`).
   - `style-src` includes `'self' 'unsafe-inline' https://fonts.googleapis.com`; `font-src` includes `'self' https://fonts.gstatic.com data:`.
   - `img-src`, `connect-src`, `frame-src`, `form-action` are explicitly scoped for Razorpay, GA4, AdSense (`ep1`/`ep2.adtrafficquality.google`), Maps, and Unsplash.
   - When `APP_ENV=production` (`isProd=true`), `upgrade-insecure-requests` is appended.

2. **Admin Studio Profile (`STUDIO_DIRECTIVES`):**
   - Triggered in `isStudioPath(req)` when hostname starts with `admin.` OR path matches `/studio`, `/studio/*`, `/api/studio*`, `/api/admin*`.
   - Enforces `frame-ancestors 'none'`, `script-src 'self'`, `script-src-attr 'none'`, `connect-src 'self'`, `form-action 'self'`, `frame-src 'none'`, `worker-src 'self'`, `img-src 'self' data: blob: https://images.unsplash.com`.

3. **Critical Nginx / CloudPanel Parity Check (Must Verify First):**
   - `deploy/nginx/cloudpanel-node-vhost.conf` emits Storefront CSP headers on `location = /index.html` and at the server block.
   - **Required Pre-Check:** Before running Admin Studio validation on `admin.<domain>`, ensure `admin.` traffic either proxies `/` and `/index.html` to Express (`createCspMiddleware`) OR uses a dedicated Admin Nginx vhost emitting `STUDIO_DIRECTIVES` (not the Storefront header). Never emit duplicate conflicting `Content-Security-Policy` headers from both Nginx and Express for Admin routes.

---

## 2. Two-Phase Staging Rollout Protocol

### Stage A — Report-Only Soak (`CSP_REPORT_ONLY=true`)

1. Set `CSP_REPORT_ONLY=true` in staging `.env` (restart `aaharnest-node`).
2. Note: While Nginx static `add_header Content-Security-Policy` overrides/coexists if served directly, proxy HTML paths through Express or align Nginx `Content-Security-Policy-Report-Only` temporarily during soak.
3. Confirm via HTTP response headers (`curl -sI https://staging.aaharnest.com/en`) that `Content-Security-Policy-Report-Only` is returned cleanly with expected directives.
4. Execute every journey in **Section 3** using Chrome DevTools (Console + Network tabs, `Preserve log` enabled, Cache disabled).

### Stage B — Enforced Cutover (`CSP_REPORT_ONLY=false`)

1. Once zero legitimate violations remain, set `CSP_REPORT_ONLY=false` in staging `.env` (restart `aaharnest-node`) and enable enforced `Content-Security-Policy` in CloudPanel Nginx.
2. Re-run **Section 3** end-to-end and verify zero broken widgets, scripts, stylesheets, workers, images, or XHR calls.

---

## 3. Mandatory Browser Test Matrix (Chrome DevTools)

| Journey ID | Surface & Route | Preconditions | Actions to Verify | Expected Header & Console Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **CSP-01** | Storefront Home & Catalog (`/en`, `/en/shop`, `/en/product/<slug>`) | Public session | Load SSR page + SPA transitions, inspect WebP/AVIF `/api/files/*` and `/images/*`, scroll, search autocomplete | `STOREFRONT_DIRECTIVES` present; zero `script-src`/`img-src`/`connect-src` errors. | `Not tested` |
| **CSP-02** | Customer Auth & Account (`/en/auth`, `/en/account`) | Public -> authenticated OTP login | Request OTP, verify session cookie `an_session` & CSRF cookie `an_csrf`, view profile/wishlist/saved addresses | `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`; zero inline script violations. | `Not tested` |
| **CSP-03** | Cart, Checkout & Razorpay Flow (`/en/cart`, `/en/checkout`) | Staging `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` configured | Open Razorpay Checkout modal, complete/cancel test payment, submit COD fallback if enabled | `checkout.razorpay.com`, `api.razorpay.com`, `lumberjack.razorpay.com`, `cdn.razorpay.com`, `rzp.io` succeed under Storefront CSP. Verify if any newly observed Razorpay telemetry subdomains trigger violations. | `Not tested` |
| **CSP-04** | Address Autocomplete / Google Maps | `GOOGLE_MAPS_BROWSER_KEY` configured | Open checkout/account address selector and trigger Places/Maps suggestions | `maps.googleapis.com` and `maps.gstatic.com` succeed cleanly without CSP blocks. | `Not tested` |
| **CSP-05** | Analytics & AdSense (Staging Toggle) | Non-placeholder GA4/AdSense integration config in `app_config` | Navigate PDP/Recipes/Articles; inspect third-party ad/beacon network calls | All loaded Google/AdSense/DoubleClick endpoints permitted by `STOREFRONT_DIRECTIVES`. Document any newly observed region domains (e.g. `region2.google-analytics.com`) if seen. | `Not tested` |
| **CSP-06** | Customer Support Chat (`/en/support` & widget) | Authenticated customer / guest session | Start chat, upload permitted attachment, post reply | `an_chat` cookie (`path=/api/support`); WebSocket/fetch polling works with `'self'` in `connect-src`. | `Not tested` |
| **CSP-07** | Admin Studio Host (`https://admin.aaharnest.com/` or `/studio`) | Staff user + MFA enrolled | Open login screen, verify MFA QR (`data:` image), edit CMS/SEO/Catalog/Compliance views, test iframe embed block check | `STUDIO_DIRECTIVES` enforced (`frame-ancestors 'none'`, `script-src 'self'`, `frame-src 'none'`); **zero** Razorpay/Ads/Maps hosts allowed; framing in external test `<iframe>` is refused by browser. | `Not tested` |
| **CSP-08** | SSR Language Switching & Redirects (`/hi`, `/or`, `/en/returns`) | Public | Load translated SSR HTML and `301` legal redirect | JSON-LD `<script type="application/ld+json">` parses cleanly (data blocks are exempt from `script-src` without requiring `'unsafe-inline'`). | `Not tested` |

---

## 4. Pass / Fail Criteria & Rollback Procedure

- **Pass Gate:** Zero CSP Console errors on all 8 journeys (`CSP-01` through `CSP-08`), zero functional regressions in Razorpay checkout, Google Maps, image uploads, MFA QR rendering, or Admin Studio tabs, and verified `frame-ancestors 'none'` enforcement on `admin.*` and `/studio`.
- **Violation Triage Rule:** Never resolve a violation by adding `'unsafe-inline'` or `'unsafe-eval'` to `script-src` or widening `default-src` / `object-src`. Only add strictly verified third-party subdomains via an audited PR if a vendor SDK legitimately introduces a regional endpoint.
- **Immediate Rollback (Zero-Code):**
  1. Switch `.env` on staging/prod from `CSP_REPORT_ONLY=false` back to `CSP_REPORT_ONLY=true`.
  2. Reload Express (`sudo systemctl restart aaharnest-node`) and switch Nginx vhost `Content-Security-Policy` to `Content-Security-Policy-Report-Only` (`sudo nginx -t && sudo systemctl reload nginx`).
