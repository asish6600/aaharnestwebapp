# AaharNest Phase 2C — Seed Schema & Migration Report

## 1. Source Alignment (`server/seed-data.json` vs Python `seed.py` / `catalog.py` / `odia_recipes.py`)

Verified programmatically against `backend/catalog.py`, `backend/odia_recipes.py`, `backend/seed_content.json`, and `backend/seed.py`:

| Entity | Seed Collection | Count | Schema Alignment Status |
|---|---|---|---|
| Categories | `categories` | **15** | Exact match (`slug`, `name`, `note`, `image`, `subcategories`, `status`, `id`, `created_at`). |
| Products & Variants | `products` | **112** | **86 primary** (`78` regular + `4` combos + `4` Today's Deal entries [`3` visible, `1` hidden]) **+ 26 variant children** = **112 total** (`combos` and `deals` are subsets of the 86 primary products, not extra records). |
| Odia Recipes | `recipes` | **34** | Exact match (`slug`, `title`, `image`, `minutes`, `ingredients`, `steps`, `cuisine`, `meal`, `nutrition`, `status`). |
| Editorial Articles | `articles` | **15** | Exact match with `backend/seed_content.json` (`kind != "recipe"`). Note: `article:indian-breakfast-ideas` references `/images/hero-idli.webp`, preserved unchanged pending media cleanup. |
| Campaigns | `campaigns` | **8** | Launch campaign + 7 festival templates (`status: "inactive"` until activated in Studio). |
| Farmer Stories | `farmer_stories` | **3** | Exact match (`farmer-ragi`, `farmer-spice`, `farmer-pulse`). |

## 2. Idempotency & Data Protection Guarantees (`server/migrations/seed.js`)

- **Version Tracking:** `SEED_VERSION = "11"` stored in `app_config` (`key: "catalog_seed_version"`).
- **Insert-Only Safeguards:** Uses MongoDB `updateOne(..., { $setOnInsert: doc }, { upsert: true })` for all seeded collections and starter `app_config` keys (`featured_categories`, `coins`, `site_integrations`).
- **Zero Overwrite on Restart:** Existing `stock`, `deal_stock`, `sales_count`, `rating`, `rating_count`, prices, `admin_managed: true` overrides, and all customer/order collections (`users`, `orders`, `addresses`, `coin_wallets`, `coin_ledger`, `reviews`, etc.) are never touched on restart or repeated `npm run seed` executions.
- **Explicit Control:** Controlled via `SEED_ON_STARTUP` (`true`/`false`) at boot or manually via `npm run seed`.

## 3. Rollback & Recovery Procedures

1. **Snapshot Before Any Schema or Seed Change (Staging):**
   ```bash
   mongodump --uri="$MONGO_URL" --db="$DB_NAME" --gzip --archive=pre-phase2-backup.archive.gz
   ```
2. **Application Code Rollback (Preserving Linear Git History):**
   - Never force-reset history or leave a server checked out on a detached commit SHA.
   - To roll back a specific commit cleanly on `staging`, create a forward-fix revert commit:
     ```bash
     git revert <commit-sha>
     ```
   - Or redeploy the previously tagged release artifact / re-enable the preserved Python FastAPI service (`systemctl start aaharnest-api`) while keeping `staging` branch history intact.
3. **Database Rollback (Only After Backing Up Post-Deploy State):**
   - Capture any newly created staging orders/users first (`mongodump` to a new archive) before restoring the pre-migration snapshot:
     ```bash
     mongorestore --uri="$MONGO_URL" --db="$DB_NAME" --drop --gzip --archive=pre-phase2-backup.archive.gz
     ```
