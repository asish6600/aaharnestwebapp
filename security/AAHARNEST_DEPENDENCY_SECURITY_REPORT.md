# AaharNest — Dependency Security Report (H6)

- **Workspace:** `C:\Users\sahoo\antigravity\aaharnest-web`
- **Branch / Baseline:** `staging` @ `1b1f2ed33b7f8f070691780c904a98d401e0c67c` (`main` unchanged @ `3f8cb534f5fa145794e1336fe5582d3baab934da`)
- **Primary Target:** `GHSA-mrhx-c7xc-m3w5` (`CVE-2023-54404`) affecting `zod < 4.6.6`

---

## 1. Investigation of `GHSA-mrhx-c7xc-m3w5`

- **Advisory Summary:** `Zod can exhaust memory while validating oversized constrained collections` (`CWE-770`, CVSS 3.1 `7.5` High, affected range `< 4.6.6`, fixed in `>= 4.6.6`).
- **Pre-Remediation Installed Versions:**
  - **Root Backend (`package.json` / `package-lock.json`):** `"zod": "^3.24.4"` resolved to `zod@3.24.4`.
  - **Frontend (`frontend/package.json` / `frontend/yarn.lock`):** `"zod": "3.24.4"` resolved to `zod@3.24.4`.
- **Registry Check:** Checked available `zod` versions on npm (`3.24.4`..`3.25.76` and `4.5.0`..`4.6.7`). No `3.x` patch exists (`npm audit` confirms `<4.6.6` across the `3.x` line, with `fixAvailable` at `zod@4.6.7`).
- **Codebase Usage Audit:**
  - **Backend:** Only `server/validators/schemas.js` (and Phase 2 `server/validators/studio-schemas.js`) import `zod`.
  - **Frontend:** `frontend/src/` contains zero direct imports of `zod` or `zodResolver` (`@hookform/resolvers@5.0.1` has peer dependency `react-hook-form: ^7.55.0` only).

---

## 2. Compatibility Analysis & Remediation Applied

Before pinning a patched version, all schemas in `server/validators/schemas.js` and `server/validators/studio-schemas.js` were evaluated against `zod@4.6.7`:

1. **Schema API Verification:**
   - `z.string().trim().toLowerCase().email(...)` works natively in `zod@4.6.7`.
   - Updated `emailField` in `server/validators/schemas.js` from `{ required_error: ... }` (ignored in Zod v4) to `{ error: "Please enter a valid email address." }` so missing email fields continue returning `"Please enter a valid email address."`, and exported `emailField` cleanly for `server/validators/studio-schemas.js`.
   - Verified `.strict()`, `.refine()`, `.default()`, `.coerce.number()`, `.transform((val, ctx) => ... ctx.addIssue(...))`, and `parseBody()` preserve identical `400` validation error behavior on missing, malformed, and unexpected keys (`"Unrecognized key: ..."`).
2. **Backend Lockfile Update:**
   - Updated `package.json` (`"zod": "4.6.7"`) and regenerated `package-lock.json` cleanly via `npm install zod@4.6.7 --save-exact`.
3. **Frontend Lockfile Update:**
   - Updated `frontend/package.json` (`"zod": "4.6.7"`) and regenerated `frontend/yarn.lock` cleanly via `yarn add zod@4.6.7 --exact`, followed by clean `yarn build`.

---

## 3. Dependency Tree & Audit Verification

| Tree | Pre-Fix `zod` | Post-Fix `zod` | Audit Result (`zod` / `GHSA-mrhx-c7xc-m3w5`) | Other Remaining Advisories |
| :--- | :--- | :--- | :--- | :--- |
| **Root Backend (`package-lock.json`)** | `3.24.4` (`1 high` vulnerability) | `4.6.7` | **Resolved** (`0 vulnerabilities` total in `npm audit --json` across 134 prod / 161 total packages) | None (`0` critical, `0` high, `0` moderate, `0` low) |
| **Frontend (`frontend/yarn.lock`)** | `3.24.4` | `4.6.7` | **Resolved** (`0` `zod` / `GHSA-mrhx-c7xc-m3w5` advisories in `yarn audit --json`) | Pre-existing CRA / webpack toolchain & `axios`/`react-router` advisories (`10 critical`, `52 high`, `33 moderate`, `8 low` in `yarn audit --groups dependencies --json`) tracked outside Phase 2 `H6` (`zod`) scope |

- **Status:**
  - **Implemented & Tested:** `zod@4.6.7` pinned in both backend (`package.json`, `package-lock.json`) and frontend (`frontend/package.json`, `frontend/yarn.lock`); compatibility verified across customer & Studio Zod schemas and frontend production build.
  - **Pending (Out of Phase 2 Scope):** Broader CRA/react-scripts & transitive frontend toolchain upgrades beyond `zod`.
