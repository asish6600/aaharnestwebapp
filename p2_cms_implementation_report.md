# AaharNest – P2 CMS Implementation Report

**Branch:** `staging` (base `f44a77db03530e6f2a2fd0e8d0ecb7606f6bbbcb`)

**Scope:** P2.1 Campaigns & Banners, P2.2 Recipes CMS, P2.3 Articles & Journal CMS, P2.4 FAQs CMS, and P2.8 Search Insights Analytics.

---

## 1. Changed & Added Files

| File | Purpose |
| --- | --- |
| [`server/routes/studio-cms.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/routes/studio-cms.js) | Restored Campaigns, Recipes, Articles, FAQs, Legal, Compliance Vault, Trust Marks, and Search Insights Express endpoints with RBAC & audit logging |
| [`server/routes/index.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/routes/index.js) | Mounted `createStudioCmsRouter` (`{ client, db, config, studioSec, supportsTransactions }`) |
| [`server/routes/studio-catalog.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/routes/studio-catalog.js) | Expanded `POST /admin/upload-image` permission check to `requirePerm("products.manage", "content.manage")` so content managers can upload banner/editorial imagery |
| [`server/routes/studio-care.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/routes/studio-care.js) | Removed read-only CMS/Trust Mark stubs superseded by `studio-cms.js` |
| [`server/repositories/catalog-repo.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/repositories/catalog-repo.js) | Exported `parseCampaignTime` alongside `isCampaignLive` to share `Asia/Kolkata` (`+05:30`) campaign timestamp parsing |
| [`server/services/search-service.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/services/search-service.js) | Updated `logSearch` to record `q`, `norm`, `results`, `result_count`, `zero`, `alias_hit`, and `at` into `search_logs` |
| [`frontend/src/studio/pages/Content.jsx`](file:///C:/Users/sahoo/antigravity/aaharnest-web/frontend/src/studio/pages/Content.jsx) | Restored full `Banners`, `Recipes` (Recipes & Articles + draft/publish/preview), and `Faqs` (create/edit/reorder/delete) Studio UIs |
| [`frontend/src/pages/Articles.jsx`](file:///C:/Users/sahoo/antigravity/aaharnest-web/frontend/src/pages/Articles.jsx) | Applied optional CMS `seo_title` and `seo_description` overrides on storefront article detail pages |
| [`frontend/src/studio/pages/GrowthSeo.jsx`](file:///C:/Users/sahoo/antigravity/aaharnest-web/frontend/src/studio/pages/GrowthSeo.jsx) | Restored Search Insights & Growth Studio analytics dashboard (`Popular`, `Zero-result`, `Alias matches`, IST daily trends, date presets/range, pagination) |
| [`frontend/src/studio/StudioApp.jsx`](file:///C:/Users/sahoo/antigravity/aaharnest-web/frontend/src/studio/StudioApp.jsx) | Granted `growth-seo` sidebar/route visibility to `["seo.manage", "products.manage"]` |
| [`server/tests/p2-cms-compliance.test.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/tests/p2-cms-compliance.test.js) | End-to-end automated unit & API tests for `P2.1`–`P2.8` |
| [`package.json`](file:///C:/Users/sahoo/antigravity/aaharnest-web/package.json) | Added `server/routes/studio-cms.js` to `lint` and `server/tests/p2-cms-compliance.test.js` to `test` & `test:unit` |

---

## 2. Implemented Endpoints, DB Operations & RBAC Checks

| Area | Method & Route | RBAC Permission | Database Operations & Safety Guards |
| --- | --- | --- | --- |
| **P2.1 Campaigns** | `GET /api/admin/campaigns` | `content.manage` | Reads `campaigns`, computes `is_live` (`isCampaignLive`) and linked `product_slugs` from `products` |
| **P2.1 Campaigns** | `POST /api/admin/campaigns` | `content.manage` | Slugifies & enforces unique `campaign_slug` (`409`), validates festival keys/animation presets/discounts (`0–90%` or flat), parses naive IST `datetime-local` values to UTC ISO (`end_at > start_at`), inserts & syncs `products.campaign_slug` inside `withTx`, audits `campaign.created` |
| **P2.1 Campaigns** | `PUT /api/admin/campaigns/:slug` | `content.manage` | Preserves immutable `campaign_slug` & existing records, updates fields & syncs `products.campaign_slug` in `withTx`, audits `campaign.updated` |
| **P2.1 Campaigns** | `POST /api/admin/campaigns/:slug/{publish,unpublish,archive}` | `content.manage` | Explicit publish (`active`), unpublish (`inactive`), or safe archive (`archived` + unlinks `products.campaign_slug`), audited |
| **P2.1 Campaigns** | `DELETE /api/admin/campaigns/:slug` | `content.manage` | Blocks deletion of active live campaigns with `409` unless archived/unpublished first or `?archive=true` (`?force=true`); unlinks `products.campaign_slug` in `withTx`, audits `campaign.deleted` |
| **P2.2 & P2.3 Content** | `GET /api/studio/content/:kind` (`recipes` / `articles`) | `content.manage` | Lists all seeded (`34` recipes, `15` articles) & Studio-authored items with optional `q` and `status` filters; synthesizes editable `body` fallback from structured `sections` |
| **P2.2 & P2.3 Content** | `POST /api/studio/content/:kind`, `PUT /api/studio/content/:kind/:slug` | `content.manage` | Manages ingredients, steps, `prep`/`cook`/`total` times, `minutes`, category, image (`POST /api/admin/upload-image`), structured `sections` (`## Heading`, `- bullet`, paragraphs), and `seo_title`/`seo_description`; preserves existing Odia/Hindi fields when untouched, audits `content.{kind}.{created,updated}` |
| **P2.2 & P2.3 Content** | `POST /api/studio/content/:kind/:slug/{publish,unpublish}` | `content.manage` | Explicit `PUBLISHED` / `DRAFT` toggle with `audit_logs` |
| **P2.4 FAQs** | `GET/POST/PUT/DELETE /api/studio/faqs*`, `PUT /api/studio/faqs/reorder` | `content.manage` | Full CRUD, group categorization, explicit ordering (`reorder` via `withTx`), soft delete (`deleted: true, status: "DRAFT"`), audited (`content.faq.*`); public storefront reads via `GET /api/content/faqs` |
| **P2.8 Search Insights** | `GET /api/studio/search-insights` | `products.manage`, `seo.manage`, `content.manage` | Aggregates `search_logs` across `days` (`1–365`) or IST `start_date`/`end_date` into `popular`, `zero_result`, `alias_driven` buckets, summary KPIs, IST daily `trends`, and pagination (`page`, `page_size`) |

---

## 3. Verification Results

- **Unit & Integration Suites (run after final code edit):**
  - `node --test server/tests/p2-cms-compliance.test.js server/tests/phase4-studio.test.js`: **12 / 12 PASS** (`0` failed, `0` skipped)
  - `node --test server/catalog-logic.test.js server/tests/api-and-checkout.test.js server/tests/phase3-transactions.test.js server/tests/security.test.js server/tests/seed-guard.test.js`: **28 / 28 PASS** (`0` failed, `0` skipped)
  - `npm.cmd run lint`, `yarn.cmd --cwd frontend build`, `git diff --check`: **PASS**
- **Asset & Live `aaharnest_test` DB Suites (executed prior to 2 frontend-only JSX polish edits in `Care.jsx`/`Content.jsx`; no backend files changed afterwards):**
  - `node --test server/tests/qa-assets.test.js`: **5 / 5 PASS**
  - `npm.cmd run test:db` (`mongo-live.test.js` on `aaharnest_test`): **4 / 4 PASS**
- **Chromium Browser QA (`http://127.0.0.1:3199/studio`, `aaharnest_test`):**
  - Verified desktop (`1440×900`) and mobile (`390×844`) layouts for Banners, Recipes (34 seeded + draft creation + preview) & Articles (15 seeded), FAQs, and Search Insights (`Popular`, `Zero-result`, `Alias matches`, IST trend chart, zero horizontal overflow). Temporary QA data on `aaharnest_test` was cleaned up afterwards.


---

## 4. Remaining Deferred Items & Limitations

- **Google Growth Integrations (Search Console, GA4 Data API, Merchant Center API, Google Ads, GEO OAuth):** Deferred until external Google service account / OAuth credentials and configuration are supplied; storefront `sitemap.xml`, `robots.txt`, canonical tags, and first-party Search Insights remain active.
- **No `aaharnest_staging` writes:** Zero database seeds or QA writes were executed against `aaharnest_staging`.
