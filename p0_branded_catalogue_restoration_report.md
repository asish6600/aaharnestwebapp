# AaharNest – P0 Branded Catalogue Restoration Report

**Branch:** `staging` (base `030d6c4c4625232961990fa05a252bfdb3c2a905`)

**Scope:** P0 Branded Product Photography & Storefront Asset Restoration (`112` SKUs, `40` pack-size variants across `14` groups, `15` categories, active launch banner, and responsive storefront/mobile image delivery)

All `112` approved WebP packshots in `backend/assets/brand_photos/` (`8` clear PET oil bottles, `100` AaharNest-branded kraft zipper pouches, and `4` branded kraft gift boxes) have been restored across `aaharnest_test` and `aaharnest_staging`, verified over HTTP `/api/files`, and confirmed visually across `1440px` desktop and `390px` mobile viewports with zero changes to product names, SKUs, prices, MRPs, stock, or publication status. All `121` legacy JPEGs (`backend/assets/media/*.jpeg`) and `242` legacy responsive WebPs (`server/assets/media-webp/*`) were preserved untouched alongside per-record `legacy_images` and `legacy_image_refs` rollback anchors.

## 1. Execution Summary Across Stages 1–4

| Stage | Target | Outcome | Key Verified Evidence |
| --- | --- | --- | --- |
| **Stage 1: Preparation & Source Validation** | Source assets + `aaharnest_test` | **PASS** | `112` `backend/assets/brand_photos/*.webp` files checksummed; POSIX `STORAGE_LOCAL_ROOT` normalized on Windows in [`server/config/env.js`](server/config/env.js); pre-migration backups captured locally outside Git; `--dry-run --test-db` verified `source_rows: 112`, `missing_source_files: []`, `missing_products: []` |
| **Stage 2: Isolated Test DB & `test:db`** | `aaharnest_test` | **PASS** | Resumed interrupted run reusing verified deterministic disk derivatives; `112/112` distinct product URLs; `40/40` variant SKUs across `14` groups (`26` non-primary + `14` primary) with distinct images; `15/15` categories & active launch banner remapped; HTTP `200` on WebP & AVIF; idempotent 2nd run (`0` changed, `112` reused); CLI `--rollback` & re-`--apply` verified; `npm run test:db` `4/4` passed |
| **Stage 3: Staging Migration** | `aaharnest_staging` (`APP_ENV=staging`) | **PASS** | Fresh Stage 3 backup captured outside Git; `--dry-run` matched test results (`112` rows, `0` missing); `--apply` populated `112` published `brand-photo-2026` `product_images` docs, updated `112` product galleries, remapped `15` categories & `aaharnest-launch-offer` banner; idempotent 2nd run (`0` changed, `112` reused); HTTP `200` on all `112/112` `800.webp` URLs; zero mutations to `name`, `sku`, `price`, `mrp`, `stock`, or `status` |
| **Stage 4: Visual & Responsive Acceptance** | Storefront (`1440px` & `390px`) | **PASS** | `yarn --cwd frontend build` compiled cleanly; `0` console errors, `0` broken `<img>` elements, `0` horizontal overflow on desktop (`<= 1440px`) and mobile (`<= 390px`), live pack-size variant photo switching confirmed |

## 2. Code & Asset Changes

- [`server/services/image-pipeline.js`](server/services/image-pipeline.js): Sharp containment canvas, median edge padding, perceptual dHash, `inspectImage`, classic enhancement, SVG watermark compositing, derivative generator (`160_webp`, `400_webp`, `400_avif`, `800_webp`, `800_avif`, `1200_webp`, `1200_jpg`, `l1200_webp`), disk verification, and `rebuildGallery`.
- [`server/scripts/import-brand-photos.js`](server/scripts/import-brand-photos.js): Production DB & `APP_ENV=production` safety guard, `--dry-run` / `--apply` / `--rollback` / `--test-db` / `--manifest`, backup archival before writes, deterministic `recId`, SHA-256 + on-disk derivative reuse across verified runs, `legacy_images` & `legacy_image_refs` preservation, and 15 category tile + active campaign banner remapping.
- [`server/config/env.js`](server/config/env.js): Resolves Linux POSIX `/...` `STORAGE_LOCAL_ROOT` paths cleanly into `<ROOT_DIR>/server/storage` on Windows while keeping POSIX paths intact on Linux hosts.
- [`server/services/search-service.js`](server/services/search-service.js) & [`server/catalog-logic.js`](server/catalog-logic.js): Propagated responsive `image_set` to search suggestions and priced cart items.
- [`frontend/src/components/CartDrawer.jsx`](frontend/src/components/CartDrawer.jsx), [`SearchDialog.jsx`](frontend/src/components/SearchDialog.jsx), [`MobileHero.jsx`](frontend/src/components/MobileHero.jsx), [`MobileHome.jsx`](frontend/src/components/mobile/MobileHome.jsx), [`MobileShowcase.jsx`](frontend/src/components/MobileShowcase.jsx), and [`MobileCategories.jsx`](frontend/src/components/mobile/MobileCategories.jsx): Upgraded product/category image surfaces to `ProductImg` / live category URLs and regenerated all 15 static `frontend/public/images/m/cc_*-400.webp` tiles from `backend/assets/brand_photos/`.

## 3. Automated Checks

- `npm run lint`: **PASS**
- `npm run test:unit`: **39 / 39 PASS** (`0` failed, `0` skipped)
- `npm run test:db` (`aaharnest_test`): **4 / 4 PASS** (`0` failed, `0` skipped)
- `yarn --cwd frontend build`: **PASS**
