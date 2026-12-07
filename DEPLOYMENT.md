# AaharNest: Deploying on a Bluehost VPS with CloudPanel

The target layout uses one VPS for everything. There is no Emergent runtime, proxy, package or managed service.

```
                     ┌──────────── CloudPanel nginx (TLS, Let's Encrypt) ────────────┐
https://aaharnest.com ─┤ static React build  +  /api/ → 127.0.0.1:8001                 │
https://admin.aaharnest.com ─┤ same static build  +  /api/ → 127.0.0.1:8001          │
https://api.aaharnest.com ─┤ reverse proxy → 127.0.0.1:8001 (webhooks, health)       │
                     └───────────────────────────────────────────────────────────────┘
uvicorn (systemd: aaharnest-api)  ── MongoDB 127.0.0.1:27017 (auth on, not public)
                                  ── /var/lib/aaharnest/storage   (uploads, private files)
                                  ── backend/assets/media         (vendored catalogue photos)
cron (/etc/cron.d/aaharnest)     → POST 127.0.0.1:8001/api/cron/*  (Bearer WEBHOOK_CRON_SECRET)
```

**Why `/api` is also proxied on the storefront and admin sites:** the browser talks only to its own origin. That keeps several things working unchanged:

- The session cookies (`an_session`, `an_csrf`, `an_studio`) stay first-party.
- The CSRF double-submit token stays readable by JavaScript.
- The Admin Studio `SameSite=Strict` cookie works.
- The relative image paths stored in MongoDB (`/api/files/...`, `/api/media/...`) and `/api/sitemap.xml` keep working.

`api.aaharnest.com` stays available for Razorpay webhooks and external clients.

---

## 1. Server preparation (once, as root)

```bash
apt update && apt upgrade -y
apt install -y python3.12 python3.12-venv python3.12-dev build-essential libjpeg-dev zlib1g-dev \
               libwebp-dev libavif-dev fonts-freefont-ttf git curl unzip
# fonts-freefont-ttf provides FreeSerifBold.ttf used by the image watermark
adduser --disabled-password --gecos "" aaharnest
mkdir -p /var/lib/aaharnest/storage /var/log/aaharnest /var/backups/aaharnest
chown -R aaharnest:aaharnest /var/lib/aaharnest /var/log/aaharnest /var/backups/aaharnest
chmod 750 /var/lib/aaharnest /var/lib/aaharnest/storage /var/backups/aaharnest
```

Node 20 LTS (for building the frontend; you can also build locally and upload `build/`):
```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt install -y nodejs && npm i -g yarn
```

## 2. MongoDB (local, authenticated, never public)

Install MongoDB 7 Community from the official repository (https://www.mongodb.com/docs/manual/tutorial/install-mongodb-on-ubuntu/), then edit `/etc/mongod.conf`:
```yaml
net:
  bindIp: 127.0.0.1
  port: 27017
security:
  authorization: enabled
```
Create the users (`mongosh`):
```js
use admin
db.createUser({user: "root_admin", pwd: passwordPrompt(), roles: ["root"]})
use aaharnest
db.createUser({user: "aaharnest_app", pwd: passwordPrompt(), roles: [{role: "readWrite", db: "aaharnest"}]})
```
`systemctl enable --now mongod`. **Do not** open port 27017 in the CloudPanel or Bluehost firewall.

**Moving existing data (customers, products, orders, loyalty, admin settings):** export from the current database with `mongodump --uri="<old MONGO_URL>" --db=<old DB_NAME> --gzip --archive=aaharnest.archive.gz`. Then restore without dropping anything:
```bash
mongorestore --uri="mongodb://aaharnest_app:***@127.0.0.1:27017/?authSource=aaharnest" \
  --nsFrom='<old DB_NAME>.*' --nsTo='aaharnest.*' --gzip --archive=aaharnest.archive.gz
```
Startup is safe on existing data:
- It only creates missing indexes.
- The seed only inserts missing records and never touches records marked `admin_managed`.
- Set `SEED_ON_STARTUP=false` to skip seeding entirely.

## 3. Backend

```bash
su - aaharnest
mkdir -p ~/app && cd ~/app && unzip /path/AaharNest-selfhost.zip    # or git clone (private repo)
cd backend
python3.12 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt          # standard PyPI only — no Emergent index
cp .env.example .env && chmod 600 .env && nano .env   # fill in every CHANGE_ME / key
.venv/bin/python -c "import server" && echo "imports OK"
```

Install the service (as root):
```bash
cp /home/aaharnest/app/deploy/systemd/aaharnest-api.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now aaharnest-api
curl -s http://127.0.0.1:8001/api/health
```

`/api/health` reports Mongo, storage, email, AI and Razorpay configuration as booleans only, never the secrets themselves. Logs: `journalctl -u aaharnest-api -f`.

Keep a **single** uvicorn worker. The image queue workers and the debounced SEO sync run in-process. The `.venv`, `.env` and source stay under `/home/aaharnest/app`, which is not inside any web root.

## 4. Frontend build

```bash
cd ~/app/frontend
cp .env.production.example .env.production     # REACT_APP_BACKEND_URL stays EMPTY
yarn install --frozen-lockfile
yarn build                                     # writes build/ and public/robots.txt
```
Copy `build/*` into the document root of **both** static sites, for example:
```bash
rsync -a --delete build/ /home/aaharnest-com/htdocs/aaharnest.com/
rsync -a --delete build/ /home/admin-aaharnest/htdocs/admin.aaharnest.com/
```
The same bundle serves both sites: `admin.*` hostnames open the Admin Studio at `/`, and the storefront serves `/en`, `/hi`, `/or` and the other languages.

## 5. CloudPanel sites, DNS and SSL

| Site | CloudPanel type | Notes |
|---|---|---|
| `aaharnest.com` (+ `www`) | Static HTML | add the vhost blocks from `deploy/nginx/cloudpanel-vhost-snippets.conf` §1 |
| `admin.aaharnest.com` | Static HTML | same blocks §1 |
| `api.aaharnest.com` | Reverse Proxy → `http://127.0.0.1:8001` | blocks §3 (cron path denied publicly) |

DNS at your registrar uses `A` records pointing to the VPS IPv4 (and `AAAA` if you use IPv6):
- `@`
- `www`
- `admin`
- `api`

Then go to CloudPanel → each site → SSL/TLS → **Let's Encrypt** (renews automatically). Cookies are `Secure`, so the site must be served over HTTPS.

Firewall (CloudPanel → Security): allow only 22, 80, 443 and the CloudPanel port 8443 (ideally restricted to your IP). 8001 and 27017 stay closed.

## 6. Scheduled jobs (replaces the Emergent webhook-cron)

```bash
chmod +x /home/aaharnest/app/deploy/cron/aaharnest-cron.sh /home/aaharnest/app/deploy/backup/*.sh
cp /home/aaharnest/app/deploy/cron/aaharnest.crontab /etc/cron.d/aaharnest && chmod 644 /etc/cron.d/aaharnest
```

| Job | Schedule (IST) | Purpose |
|---|---|---|
| seo-monitor | 06:30 daily | technical SEO audit, sitemap/feed checks, alerts |
| seo-sync | every 30 min | re-validate changed products, Merchant sync |
| geo-perplexity | Mon 05:00 | AI-visibility check (skips when no Perplexity key) |
| payments-expire | every 5 min | reminder emails and auto-cancel of unpaid online orders |
| backup | 02:15 daily | Mongo dump, uploads and `.env` (see §10) |

## 7. Email: Resend

1. Go to resend.com → Domains → add `aaharnest.com`, then add the SPF, DKIM (and optional DMARC) DNS records it shows, and wait for **Verified**.
2. Go to API Keys → create a key with the **Sending access** permission.
3. In `.env`, set `EMAIL_PROVIDER=resend` and `RESEND_API_KEY`. Set `EMAIL_FROM_ADDRESS` to an address on the verified domain, plus `EMAIL_FROM_NAME`, `EMAIL_REPLY_TO`, `SUPPORT_TICKET_EMAIL` and `INVOICE_ADMIN_EMAILS`.
4. Run `systemctl restart aaharnest-api`, then request a login code on the site.

How sending behaves:
- Each send retries 429, 5xx and network errors up to 3 times, using a stable `Idempotency-Key` so Resend never sends twice.
- A PDF invoice that Resend rejects is retried once without the attachment.
- If email is not configured, OTP requests return a clear 503. Sending is never silently skipped.

## 8. AI providers

**Gemini (all text AI: SEO studio drafts and the support chatbot)**
1. Go to https://aistudio.google.com → Get API key, and link a billed Google Cloud project for production quotas.
2. Set `.env`: `AI_PROVIDER=gemini`, `AI_API_KEY=<key>`, `AI_MODEL=gemini-3.8-flash`. You can change the model at any time without a code change, and per-feature overrides are available: `SEO_AI_MODEL`, `SUPPORT_BOT_MODEL`.
3. `AI_FALLBACK_MODELS=gemini-3.5-flash-lite,gemini-flash-lite-latest` is used automatically when the main model is overloaded (503), rate-limited (429), retired (404) or times out. The chatbot caps the whole chain at 40 s and then gives its rule-based answer. Enable billing on the key's Google Cloud project, because free-tier quota runs out quickly.

**Cloudflare Workers AI (image retouching only)**
1. Go to Cloudflare dashboard → Workers AI → copy your **Account ID**.
2. Go to My Profile → API Tokens → Create token → template *Workers AI* (permission: Workers AI Read and Edit).
3. Set `.env`: `AI_IMAGE_PROVIDER=cloudflare`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `AI_IMAGE_MODEL=@cf/black-forest-labs/flux-2-dev`.

Safety behaviour is unchanged:
- Every AI image is compared with the original by the structural check (edge correlation, colour shift and aspect ratio). It is discarded if it altered the product, and the classic correction is used instead.
- Every AI-processed image is flagged for review and nothing is published without Studio approval.
- SEO drafts are stored as `PENDING` suggestions and only go live when approved.
- If a key is missing: the support bot uses its rule-based answers and raises human tickets, SEO drafts return a clear "not configured" message, and the image pipeline uses careful classic correction. Shopping, checkout, accounts and administration are unaffected.

**Branded product photos.** These are generated once with your Cloudflare key:
```bash
.venv/bin/python scripts/brand_product_photos.py --slugs cold-pressed-sesame-oil   # preview: writes files, DB unchanged
.venv/bin/python scripts/brand_product_photos.py --all --apply --skip-done          # all products; safe to re-run
```
- The run needs the Cloudflare **Workers Paid** plan. The free allowance of 10,000 neurons per day covers only a handful of images.
- The script stops cleanly when the quota runs out. Re-run it with `--skip-done` to continue where it stopped.

## 9. File storage

**Recommendation: `STORAGE_BACKEND=local`** on the VPS disk (`/var/lib/aaharnest/storage`).
- **Cost and operations:** it costs nothing extra, is covered by the nightly backup, and has no extra service to secure. Watch the disk usage (each product photo produces about 12 derivatives of roughly 30–150 KB each).
- **When to switch:** if you add more servers or outgrow the disk, switch to `STORAGE_BACKEND=s3` with your existing private bucket in `ap-south-1`. You pay S3 storage, request and egress fees, with no code change.
- **Access control is the same on both backends:**
  - Public product images are served through `/api/files/...`.
  - The `private/` originals and the compliance documents are served only through permission-checked Studio routes.
  - `storage.presigned_url()` is available for short-lived direct S3 links.

**Migrating files already stored in Emergent object storage.** Run this before the Emergent project is shut down. It keeps the same paths, so no database reference changes:
```bash
cd ~/app/backend
.venv/bin/python scripts/migrate_legacy_storage.py --from-emergent                 # dry run: lists what would be copied
LEGACY_EMERGENT_STORAGE_KEY='<old EMERGENT_LLM_KEY>' \
  .venv/bin/python scripts/migrate_legacy_storage.py --from-emergent --apply        # copies, never deletes
```
Use `--from-dir <folder>` instead if you have a file export. The script skips objects that already exist and writes `storage_migration_report.json`. After this step, revoke the old Emergent key.

**Catalogue, recipe and farmer photos and the email banner** were hot-linked from Emergent's image CDN. They are now vendored in `backend/assets/media/` and served at `/api/media/<file>`. To rewrite the references in your existing database (it backs up every changed document into `migration_backups` and deletes nothing):
```bash
.venv/bin/python scripts/migrate_legacy_urls.py --download   # dry run + fetch any CDN file not yet vendored
.venv/bin/python scripts/migrate_legacy_urls.py --apply
```
The same script turns absolute `https://*.preview.emergentagent.com/api/files/...` URLs into relative `/api/files/...` URLs.

**AaharNest branded product photography (one unique photo per product/SKU, 112 total).** The source photos ship in `backend/assets/brand_photos/<product-id>.webp`. Run this after the database restore and the URL migration. It builds the AVIF/WebP/JPEG square and landscape derivatives into your configured storage, checks that each file reads back, publishes the photos in Studio → Images (slot 0), and repoints category tiles and campaign banners. Old images stay in `legacy_images` / `legacy_image_refs` and on disk. The script is idempotent:
```bash
.venv/bin/python scripts/import_brand_photos.py import     # writes memory/product_image_mapping.md
.venv/bin/python scripts/import_brand_photos.py rollback   # restores every previous image if ever needed
```
If your restored database came from this preview after the import, the photos are already published. In that case, copy the `aaharnest/img/` and `aaharnest/private/originals/` storage folders across, or simply run `import` again.

## 10. Backups and recovery

- `deploy/backup/backup.sh` runs nightly via cron (default env `/home/aaharnest/app/.env`). It uses a temporary `0600` `mongodump --config` file (keeping DB credentials off process CLI arguments), writes verified `mongo-<DB_NAME>.archive.gz` and `storage.tar.gz` into `/var/backups/aaharnest/<timestamp>`, and retains 14 days.
- **No plaintext `.env` in backups:** `backup.sh` never copies unencrypted `.env` into `/var/backups/aaharnest`. To include an encrypted configuration backup, configure either `BACKUP_PASSPHRASE_FILE` (pointing to a `0400` passphrase file stored **outside** `/var/backups/aaharnest`, e.g., `/etc/aaharnest/backup-passphrase`) or `BACKUP_GPG_RECIPIENT` to emit `env.gpg` (AES-256 GPG). Keep decryption keys/passphrases separately in a password manager / KMS — never alongside backups.
- **Off-site copy (required for real recovery):** sync verified backups off-site, for example `rclone sync /var/backups/aaharnest remote:aaharnest-backups`.
- **Restore:** run `deploy/backup/restore.sh /var/backups/aaharnest/<timestamp>` (uses temporary `0600` `--config` and verifies archive integrity before `mongorestore`). It never runs `--drop`, and existing documents and files are kept. For a clean point-in-time restore, restore into a new `DB_NAME`, verify it, then point `.env` at it. Decrypt `env.gpg` manually only on the target host (`gpg -d <backup>/env.gpg > /home/aaharnest/app/.env && chmod 600 /home/aaharnest/app/.env`).
- Test a restore every quarter on a staging database.

## 11. Security checklist

- [ ] `.env` files are `chmod 600`, owned by `aaharnest`, never committed (`.gitignore` covers them; only `*.example` is tracked).
- [ ] **Rotate everything that was ever in the Emergent `.env` or Git history:**
  - Revoke the Emergent LLM and email keys.
  - Choose a new `ADMIN_PASSWORD` and change the Super Admin password in the Studio.
  - Generate a new `WEBHOOK_CRON_SECRET`.
  - Generate a new `STUDIO_SECRET_KEY`. Staff then re-enrol MFA with `python create_staff.py reset-mfa <email>`, and Google is reconnected.
  - Rotate Razorpay test keys and the webhook secret if they were ever shared.
- [ ] Publish from a **fresh private repository** (or purge history with `git filter-repo`), because the old history contains `.env` values.
- [ ] Delete the preview QA staff accounts: `db.staff.deleteMany({email: /@qa\.aaharnest\.com$/})`. `create_staff.py qa-seed` refuses to run when `APP_ENV=production`.
- [ ] Set `APP_ENV=production`. This disables `/api/docs` and `/api/openapi.json` and turns off every preview-only behaviour, including the mobile-OTP dev code and the placeholder trust marks.
- [ ] `CORS_ORIGINS` lists only the three live origins (a `*` value is ignored).
- [ ] Set `TRUSTED_PROXY_HOPS=1` when CloudPanel Nginx sits directly in front of Node (`HOST=127.0.0.1`, `PORT=3000`, Nginx `proxy_set_header X-Forwarded-For $remote_addr;`). If Cloudflare sits in front of Nginx, either configure `ngx_http_realip_module` + keep `TRUSTED_PROXY_HOPS=1` or set `TRUSTED_PROXY_HOPS=2` with `TRUSTED_PROXY_IPS=loopback,<Cloudflare CIDRs>`. Use `TRUSTED_PROXY_HOPS=0` only when hitting Express directly without a reverse proxy. Without the correct value, rate limits and audit IPs are wrong.
- [ ] MongoDB is bound to 127.0.0.1 with auth, and ports 8001 and 27017 are closed in the firewall.
- [ ] The nginx snippets deny dotfiles, `.env`, `.map`, `.py` and backups, and `/api/cron/` is denied on `api.aaharnest.com`.

## 12. Razorpay (Test Mode first)

- Set `RAZORPAY_KEY_ID=rzp_test_...`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`.
- `rzp_live_` keys are **refused** unless you also set `RAZORPAY_ALLOW_LIVE=true`. Live mode never switches on automatically.
- Webhook: Razorpay Dashboard → Webhooks → URL `https://api.aaharnest.com/api/studio/webhooks/razorpay`, with events `payment.captured`, `payment.failed`, `order.paid`, `refund.processed` and `refund.failed`, and the same secret.
- Cash on delivery works with or without Razorpay keys.

## 13. Go-live verification

```bash
curl -s https://api.aaharnest.com/api/health
cd ~/app/backend && BASE=https://aaharnest.com .venv/bin/python tests/selfhost_smoke.py
```
`selfhost_smoke.py` prints PASS, FAIL or AWAITING-CREDENTIALS for each check:
- health
- products and images
- sitemap, robots and the merchant feed
- OTP email
- customer login, cart and COD order
- Razorpay
- chatbot
- Studio login and permissions
- image upload, pipeline and download
- SEO AI

It creates only TEST_ data and removes it afterwards. The Studio checks need QA staff, so they are meant for staging only.
