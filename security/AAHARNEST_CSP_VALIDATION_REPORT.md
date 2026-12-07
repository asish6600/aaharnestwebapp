# AaharNest — Content Security Policy (CSP) Validation Report (H1)

- **Workspace:** `C:\Users\sahoo\antigravity\aaharnest-web`
- **Branch / Baseline:** `staging` @ `1b1f2ed33b7f8f070691780c904a98d401e0c67c` (`main` unchanged @ `3f8cb534f5fa145794e1336fe5582d3baab934da`)
- **Modified / Added Files:**
  - `server/security/csp.js` (new centralized policy builder & route/host-aware Express middleware)
  - `server/app.js` (wired `createCspMiddleware({ config })` cleanly alongside `helmet`)
  - `server/config/env.js` (added `CSP_REPORT_ONLY` -> `config.cspReportOnly`)
  - `frontend/public/index.html` & `frontend/src/index.js` (relocated `PerformanceServerTiming` `error` listener into `frontend/src/index.js` so `frontend/build/index.html` has zero executable inline `<script>` tags)
  - `deploy/nginx/cloudpanel-node-vhost.conf` (added matching enforced `Content-Security-Policy` on server and `location = /index.html` blocks + `X-Content-Type-Options` on `/static/`)

---

## 1. Legitimate Origin Inventory

| Category | Storefront Origins Allowed | Admin Studio Origins Allowed | Source / Justification |
| :--- | :--- | :--- | :--- |
| **`default-src`** | `'self'` | `'self'` | Baseline self-origin restriction |
| **`script-src`** | `'self'`, `https://checkout.razorpay.com`, `https://www.googletagmanager.com`, `https://pagead2.googlesyndication.com`, `https://googleads.g.doubleclick.net`, `https://tpc.googlesyndication.com`, `https://maps.googleapis.com`, `https://www.google.com`, `https://www.gstatic.com` | `'self'` | Razorpay Checkout JS (`frontend/src/lib/razorpay.js`), GA4/GTM/AdSense (`frontend/src/components/SiteIntegrations.jsx`), Google Places Autocomplete (`frontend/src/components/account/AddressSearch.jsx`); Admin Studio needs no third-party scripts |
| **`script-src-attr`** | `'none'` | `'none'` | Blocks inline event handler attributes (`onclick=`, `onerror=`, etc.) |
| **`style-src`** | `'self'`, `'unsafe-inline'`, `https://fonts.googleapis.com` | `'self'`, `'unsafe-inline'`, `https://fonts.googleapis.com` | Google Fonts stylesheets (`index.html`, `studio.css`); `'unsafe-inline'` exception documented below |
| **`font-src`** | `'self'`, `https://fonts.gstatic.com`, `data:` | `'self'`, `https://fonts.gstatic.com`, `data:` | Google Fonts font binaries |
| **`img-src`** | `'self'`, `data:`, `blob:`, `https://images.unsplash.com`, `https://www.googletagmanager.com`, `https://www.google-analytics.com`, `https://maps.gstatic.com`, `https://maps.googleapis.com`, `https://pagead2.googlesyndication.com`, `https://googleads.g.doubleclick.net`, `https://tpc.googlesyndication.com`, `https://checkout.razorpay.com`, `https://cdn.razorpay.com`, `https://rzp.io`, `https://ep1.adtrafficquality.google` | `'self'`, `data:`, `blob:`, `https://images.unsplash.com` | Storefront media/derivatives, festival/hero Unsplash photography, Razorpay & Google tag/map assets, Studio login hero (`AuthPages.jsx`) and SVG QR MFA data URI (`qrSvgDataUrl`) |
| **`connect-src`** | `'self'`, `https://api.razorpay.com`, `https://lumberjack.razorpay.com`, `https://www.google-analytics.com`, `https://analytics.google.com`, `https://region1.google-analytics.com`, `https://stats.g.doubleclick.net`, `https://www.googletagmanager.com`, `https://maps.googleapis.com`, `https://pagead2.googlesyndication.com`, `https://ep1.adtrafficquality.google` | `'self'` | Razorpay API + telemetry, GA4/GTM/Ads beacons, Places API calls; Studio communicates exclusively with `'self'` API |
| **`frame-src`** | `'self'`, `https://api.razorpay.com`, `https://checkout.razorpay.com`, `https://googleads.g.doubleclick.net`, `https://tpc.googlesyndication.com`, `https://ep2.adtrafficquality.google`, `https://www.google.com` | `'none'` | Razorpay Checkout & AdSense frames on Storefront; zero frames in Admin Studio |
| **`frame-ancestors`** | `'self'` | `'none'` | Strict anti-clickjacking isolation for Admin Studio (`X-Frame-Options: DENY` also emitted on `/api/studio` & `/api/admin`) |
| **`object-src` / `base-uri`** | `'none'` / `'self'` | `'none'` / `'self'` | Blocks `<object>`/`<embed>` plugins and `<base>` hijacking |
| **`form-action`** | `'self'`, `https://api.razorpay.com` | `'self'` | Restricts form targets |
| **`upgrade-insecure-requests`** | Emitted when `APP_ENV=production` | Emitted when `APP_ENV=production` | Enforced in production HTTPS without breaking local HTTP staging/test harnesses |

---

## 2. Policy Hardening & Exceptions

1. **Zero `'unsafe-eval'` & Zero `'unsafe-inline'` in `script-src`:**
   - Verified `frontend/build/index.html` contains **0** executable inline `<script>` tags after moving the `PerformanceServerTiming` `error` listener from `frontend/public/index.html` to `frontend/src/index.js`.
   - JSON-LD blocks (`<script type="application/ld+json">`) injected by `server/services/seo-html.js` and `common.jsx`/`useProductSEO.js` are non-executable data blocks unaffected by `script-src`.
   - Runtime integrations (`SiteIntegrations.jsx`, `razorpay.js`, `AddressSearch.jsx`) inject external `<script src="...">` elements via DOM APIs without `eval()` or inline `<script>` text bodies.
2. **Zero Wildcard `*` Origin Shortcuts:**
   - Replaced any wildcard pattern with explicit hostnames (`https://checkout.razorpay.com`, `https://cdn.razorpay.com`, `https://rzp.io`, explicit Google endpoints).
3. **Documented Exception (`style-src 'unsafe-inline'`):**
   - Retained **only** in `style-src` (never in `script-src` or `default-src`) because Tailwind utility inline style bindings, Radix UI positioning portals, Razorpay Checkout modal DOM, and Google Maps Places autocomplete inject inline `style=""` attributes and runtime `<style>` elements. `style-src` still restricts external stylesheet loads strictly to `'self'` and `https://fonts.googleapis.com`.
4. **Safe Proxy Host Detection (`isStudioPath`):**
   - Uses Express `req.hostname` (respecting `TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_IPS` instead of raw spoofing-prone `X-Forwarded-Host`) plus path matching (`/studio`, `/api/studio`, `/api/admin`) so untrusted callers cannot spoof `admin.` host headers on direct socket paths.

---

## 3. Report-Only Rollout Support & Validation Status

- **Report-Only Toggle (`CSP_REPORT_ONLY`):** Setting `CSP_REPORT_ONLY=true` switches Express header output from `Content-Security-Policy` to `Content-Security-Policy-Report-Only`, allowing staging canary observation prior to strict enforcement. Default (`false` / unset) enforces `Content-Security-Policy`.
- **Tested (Automated):**
  - `server/tests/phase2-p1-security.test.js` validates `frontend/build/index.html` contains zero inline executable scripts, confirms Storefront (`script-src 'self' https://checkout.razorpay.com ...`, zero `'unsafe-eval'`, zero `'unsafe-inline'` in `script-src`, `object-src 'none'`, `upgrade-insecure-requests` in prod), strict Admin Studio CSP (`script-src 'self'`, `frame-ancestors 'none'`, `frame-src 'none'`) across `/studio` and `Host: admin.aaharnest.com`, `CSP_REPORT_ONLY=true` header switching, and `deploy/nginx/cloudpanel-node-vhost.conf` alignment.
- **Pending Live Browser Telemetry:** Live production third-party tag execution (live Razorpay Checkout modal payment + live GA4/GTM/AdSense + Maps Places in Chrome DevTools against staging CloudPanel Nginx) requires deployment to staging Nginx with valid gateway/Google credentials.
