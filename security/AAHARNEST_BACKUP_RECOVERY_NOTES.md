# AaharNest — Hardened Backup, Restore & Proxy Recovery Notes

- **Updated Scripts:** `deploy/backup/backup.sh`, `deploy/backup/restore.sh`, `deploy/cron/aaharnest-cron.sh`, `deploy/nginx/cloudpanel-node-vhost.conf`, `DEPLOYMENT.md`

---

## 1. Key Security Changes in Backup & Cron Scripts

1. **Zero CLI Secrets (`mongodump`, `mongorestore`, `curl`):**
   - `backup.sh` and `restore.sh` write a single-quoted YAML `uri:` configuration to a `mktemp` file created under `umask 077` (`chmod 600`) and pass `--config="$TMP_MONGO_CFG"`, removing `MONGO_URL` (database user/password) from `ps aux` process listings.
   - `aaharnest-cron.sh` writes `"Authorization: Bearer ..."` into a `chmod 600` temporary `curl -K` config file, removing `WEBHOOK_CRON_SECRET` from `ps aux`.
   - `trap cleanup EXIT HUP INT TERM` ensures temporary credential files are removed immediately on normal exit or signal interruption.
2. **No Plaintext `.env` Inside Backup Archives:**
   - `backup.sh` **never** copies `.env` into `/var/backups/aaharnest/<timestamp>/` and runs a post-step safety check failing the backup if any `*.env` file appears inside `$DEST`.
3. **Authenticated Encrypted Configuration Backup (`env.gpg`):**
   - Set **either**:
     - `BACKUP_GPG_RECIPIENT="<key-id-or-fingerprint>"` (asymmetric GPG public-key encryption; private decryption key stays **off the web VPS**), **or**
     - `BACKUP_PASSPHRASE_FILE="/etc/aaharnest/backup-passphrase"` (`chmod 400`, stored strictly **outside** `/var/backups/aaharnest` — `backup.sh` rejects any passphrase file placed inside `$BACKUP_DIR`). Uses `gpg --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512`.
   - If neither variable is configured, `backup.sh` cleanly omits `.env` from backups and prints a non-secret warning notice.
4. **Archive Verification:**
   - `backup.sh` validates non-empty archive creation, runs `gzip -t` on `mongo-<DB_NAME>.archive.gz`, and verifies `storage.tar.gz` readability with `gzip -t` and `tar -tzf`.
5. **Default Env Path Alignment:**
   - All three scripts default cleanly to `/home/aaharnest/app/.env` (active Node runtime) with legacy fallback `/home/aaharnest/app/backend/.env` only when `/home/aaharnest/app/.env` is absent.

---

## 2. External Key Storage & Recovery Procedure

1. **Generating & Storing the Backup Key Separately (One-Time Setup on VPS):**
   - **Recommended (Asymmetric GPG):** Generate a GPG keypair offline on an admin workstation, import **only the public key** on the VPS, keep the private key in a hardware key / encrypted password manager vault, and set `BACKUP_GPG_RECIPIENT` in cron/environment.
   - **Alternative (Symmetric Passphrase File):** Generate a strong 32-byte random passphrase (`openssl rand -base64 32`), store a copy in the team password vault, write `/etc/aaharnest/backup-passphrase` (`chown aaharnest:aaharnest`, `chmod 0400`), and set `BACKUP_PASSPHRASE_FILE=/etc/aaharnest/backup-passphrase` in `/etc/cron.d/aaharnest-node`. Never sync `/etc/aaharnest/backup-passphrase` to the off-site backup destination!
2. **Database & Storage Restore Procedure (`deploy/backup/restore.sh`):**
   - Ensure target host `/home/aaharnest/app/.env` holds target `MONGO_URL`, `DB_NAME`, and `STORAGE_LOCAL_ROOT`.
   - Run: `deploy/backup/restore.sh /var/backups/aaharnest/<TIMESTAMP>`
   - Script runs `gzip -t` on database & storage archives, verifies `tar -tzf`, invokes `mongorestore --config="$TMP_MONGO_CFG" --gzip --archive=...` (preserving existing docs without `--drop`), and restores missing storage objects with `--skip-old-files`.
3. **Recovering Encrypted `.env` (`env.gpg`):**
   - Decrypt manually onto target host only:
     - `gpg --output /home/aaharnest/app/.env --decrypt /var/backups/aaharnest/<TIMESTAMP>/env.gpg`
     - `chmod 600 /home/aaharnest/app/.env`

---

## 3. Production Nginx & Express Proxy Topology (`C2`)

- **Standard Topology (CloudPanel Nginx directly in front of Node on `127.0.0.1:3000`):**
  - `deploy/nginx/cloudpanel-node-vhost.conf` overwrites `X-Forwarded-For` with `$remote_addr` (`proxy_set_header X-Forwarded-For $remote_addr;`), stripping any client-injected leftmost IP headers.
  - `.env`: `HOST=127.0.0.1`, `PORT=3000`, `TRUSTED_PROXY_HOPS=1`, `TRUSTED_PROXY_IPS=loopback`.
  - Firewall blocks external ports `3000`/`3001`/`27017` so direct external connections cannot bypass Nginx.
- **CDN Topology (Cloudflare -> CloudPanel Nginx -> Node):**
  - Either configure Nginx `ngx_http_realip_module` (`set_real_ip_from <CF CIDRs>; real_ip_header CF-Connecting-IP;`) and keep `TRUSTED_PROXY_HOPS=1`, **or** forward CF header chains (`$proxy_add_x_forwarded_for`) with `TRUSTED_PROXY_HOPS=2` and `TRUSTED_PROXY_IPS=loopback,<Cloudflare CIDRs>`.

---

## 4. Verification Caveat

- Shell syntax (`sh -n`), zero-plaintext-`.env` invariants, temporary file cleanup, and GPG AES-256 encryption/decryption roundtrip passed in an isolated `/tmp` sandbox with mocked `mongodump`/`mongorestore`/`curl`. Real VPS execution against live Ubuntu `mongodump`/`mongorestore` and CloudPanel Nginx reload remain **external infrastructure steps** to verify during staging deployment.
