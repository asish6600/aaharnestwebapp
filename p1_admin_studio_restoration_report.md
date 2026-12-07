# AaharNest – P1 Admin Studio Restoration Report

**Branch:** `staging` (base `030d6c4c4625232961990fa05a252bfdb3c2a905`)

**Scope:** Stage 5 — P1 Admin Studio Feature Restoration (Staff Password Recovery, Scannable TOTP QR, Combo Builder, Today's Deals Management, Image Pipeline & Watermark Controls)

All 6 P1 Admin Studio capabilities have been implemented, covered by automated tests in [`server/tests/phase4-studio.test.js`](server/tests/phase4-studio.test.js), and verified in Chromium against the compiled React Admin Studio frontend and Node.js Express APIs while preserving Argon2id hashing, mandatory TOTP MFA, RBAC permission gates, double-submit CSRF protection, append-only audit-log chaining, atomic refunds, and Razorpay disabled safeguards (`RAZORPAY_ALLOW_LIVE=false`).

## 1. Restored P1 Capabilities

| # | Capability | Backend (`server/`) | Frontend (`frontend/src/studio/`) |
| --- | --- | --- | --- |
| **1** | **Staff password recovery & secure reset** | `POST /studio/auth/password/forgot` & `POST /studio/auth/password/reset` in [`server/routes/studio-auth.js`](server/routes/studio-auth.js); wired `emailService` in [`server/routes/index.js`](server/routes/index.js); hashed single-use `staff_reset_tokens`, IP rate limiting, TOTP / recovery-code check, Argon2id rotation, session revocation & audit events | Recovery-code fallback toggle and password policy validation in [`AuthPages.jsx`](frontend/src/studio/pages/AuthPages.jsx) |
| **2** | **Genuine scannable TOTP QR generation** | Async `qrSvgDataUrl(otpauthUri)` via `qrcode` in [`server/security/studio-auth.js`](server/security/studio-auth.js) & [`server/routes/studio-auth.js`](server/routes/studio-auth.js) | Scannable SVG QR matrix (`data:image/svg+xml;base64,...`) rendered inside `[data-testid="mfa-qr-image"]` |
| **3** | **Combo item picker & pricing preview** | `POST /admin/combos/preview` and `net_quantity` combo persistence in [`server/routes/studio-catalog.js`](server/routes/studio-catalog.js) | Interactive `ComboBuilder` candidate picker, qty steppers, `0–50%` bundle discount & live preview in [`Catalog.jsx`](frontend/src/studio/pages/Catalog.jsx) |
| **4** | **Deal scheduling, stock, badges & ordering** | `PUT /admin/deals/reorder`, IST `normalizeDealDatetime`, optional `deal_stock` cap, `deal_badge`, price upper guard, `clear_dates`/`clear_stock` & audit logs in [`server/routes/studio-catalog.js`](server/routes/studio-catalog.js) | Today's Deals Up/Down reorder buttons, IST schedule column, badge/cap display, and `DealDialog` editor in [`Catalog.jsx`](frontend/src/studio/pages/Catalog.jsx) |
| **5** | **Image approval, rejection, replacement & restoration** | Private originals/enhanced streaming (`GET /studio/images/:id/file/:kind`), Sharp pipeline (`upload`, `approve`, `reject`, `regenerate`, `restore-original`, `retry`, `replace`), SHA-256 + dHash duplicate guard, unauthenticated `/files/.../private/...` `404` guard in [`server/routes/studio-catalog.js`](server/routes/studio-catalog.js) | Full `Images` workspace (`UploadPanel`, `FilterPills`, `ReviewDialog` previews, Approve, Regenerate, Restore original, Replace, Reject, Version history & Activity log) in [`Images.jsx`](frontend/src/studio/pages/Images.jsx) |
| **6** | **Watermark configuration & derivative regeneration** | `GET/PUT /studio/images/settings/watermark`, `POST /studio/images/:id/watermark`, `POST /studio/images/regenerate-watermarks`, and `POST /studio/images/backfill` using [`server/services/image-pipeline.js`](server/services/image-pipeline.js) | `WatermarkPanel` (`position`, `scale`, `opacity`, Save, Regenerate published, Backfill) and per-image watermark override controls in [`Images.jsx`](frontend/src/studio/pages/Images.jsx) |

## 2. Verification Summary

- `npm run lint`: **PASS** (`0` syntax errors)
- `npm run test:unit`: **39 / 39 PASS** (`0` failed, `0` skipped), including full end-to-end P1 test suite in [`server/tests/phase4-studio.test.js`](server/tests/phase4-studio.test.js)
- `npm run test:db` (`aaharnest_test`): **4 / 4 PASS** (`0` failed, `0` skipped)
- `yarn --cwd frontend build`: **PASS**
- **Studio Browser UI QA (`1440px`):** Verified login, scannable TOTP QR SVG, password reset UI + recovery toggle, Combo Builder preview, Today's Deals edit/reorder, and Product Images review/watermark workspace with `0` console errors and `0` unexpected HTTP `>= 400` responses; temporary QA test accounts were removed immediately after verification.
