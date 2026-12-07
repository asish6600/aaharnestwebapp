# AaharNest – P2 Compliance Management Report

**Branch:** `staging` (base `f44a77db03530e6f2a2fd0e8d0ecb7606f6bbbcb`)

**Scope:** P2.4 Legal CMS, P2.5 Private Compliance Document Vault, P2.6 FSSAI & ISO Trust Marks, and P2.7 Human Customer Support Escalation.

---

## 1. Changed & Added Files

| File | Purpose |
| --- | --- |
| [`server/routes/studio-cms.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/routes/studio-cms.js) | Implemented Legal CMS (`draft`, `publish`, `unpublish`, `versions`), Private Compliance Document Vault (`upload`, `download`, `archive`), and Trust Marks (`PUT`, `logo` upload/delete) |
| [`server/security/upload.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/security/upload.js) | Added `detectComplianceDocFormat` and `validateComplianceDocUpload` enforcing PDF (`%PDF-`) and JPEG/PNG/WEBP magic bytes, MIME/extension match, and `10 MB` size ceiling |
| [`server/repositories/support-repo.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/repositories/support-repo.js) | Updated `getTrustMarks` to include `fssai`, `iso22000`, `iso9001`, check demo/placeholder numbers, and suppress expired marks & non-preview placeholders |
| [`server/routes/studio-care.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/routes/studio-care.js) | Added `POST /studio/chats/:id/escalate`, `PATCH /studio/chats/:id/escalation`, staff assignee validation, `escalation_enabled: true`, and transactional ticket/chat linking |
| [`server/routes/index.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/routes/index.js) | Passed `client` & `supportsTransactions` into `createStudioCareRouter` and mounted `createStudioCmsRouter` |
| [`frontend/src/studio/pages/Content.jsx`](file:///C:/Users/sahoo/antigravity/aaharnest-web/frontend/src/studio/pages/Content.jsx) | Restored `Legal` (draft/preview/publish/unpublish/version restore), `Documents` (vault search, type filter, secure upload, download, archive), and `TrustMarks` logo upload/remove controls |
| [`frontend/src/studio/pages/Care.jsx`](file:///C:/Users/sahoo/antigravity/aaharnest-web/frontend/src/studio/pages/Care.jsx) | Restored `Chatbot` escalation form, staff assignment, and escalation status controls |
| [`server/tests/phase4-studio.test.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/tests/phase4-studio.test.js) | Updated pre-P2 assertion on `/api/studio/chats` to expect `escalation_enabled: true` |
| [`server/tests/p2-cms-compliance.test.js`](file:///C:/Users/sahoo/antigravity/aaharnest-web/server/tests/p2-cms-compliance.test.js) | Added automated verification for Legal CMS, Compliance Vault security, Trust Marks, and Chat Escalation |

---

## 2. Implemented Endpoints, Security Controls & RBAC Matrix

| Area | Method & Route | RBAC Permission | Security & Database Controls |
| --- | --- | --- | --- |
| **P2.4 Legal CMS** | `GET /api/studio/legal`, `GET /api/studio/legal/:slug` | `legal.manage` | Returns all 6 policy slugs (`privacy`, `terms`, `shipping`, `returns`, `cancellation`, `disclaimer`) with draft/published state & up to `20` published `versions` |
| **P2.4 Legal CMS** | `PUT /api/studio/legal/:slug/draft` | `legal.manage` | Saves structured draft (`title`, `intro`, `sections`) without modifying live storefront (`GET /api/content/legal/:slug`), audits `policy.draft_saved` |
| **P2.4 Legal CMS** | `POST /api/studio/legal/:slug/{publish,unpublish}` | `legal.manage` | Requires saved draft (`400` otherwise); snapshots versioned override into `versions` (`$slice: -20`) or unpublishes back to built-in text; audits `policy.published` / `policy.unpublished` |
| **P2.5 Document Vault** | `GET /api/studio/documents` | `documents.manage` | Filters `compliance_documents` (`deleted != true`), strips internal `storage_path`, computes server-side `validity` (`VALID`, `EXPIRING` <= 30d, `EXPIRED`, `NO_EXPIRY`) |
| **P2.5 Document Vault** | `POST /api/studio/documents` | `documents.manage` | Validates MIME, filename extension, `<= 10 MB`, and binary magic bytes (`%PDF-`, JPEG, PNG, WEBP); stores UUID files under `storage/private/compliance/` (explicitly blocked `404` on public `/api/files/{*relPath}`), audits `document.uploaded` |
| **P2.5 Document Vault** | `GET /api/studio/documents/:id/file` | `documents.manage` | Staff-authenticated download using `safeJoinWithin`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition: attachment`, audits `document.downloaded` |
| **P2.5 Document Vault** | `DELETE /api/studio/documents/:id` | `documents.manage` | Soft-archives record (`deleted: true, archived_at, archived_by`) preserving audit trail, audits `document.archived` |
| **P2.6 Trust Marks** | `GET /api/studio/trust-marks`, `PUT /api/studio/trust-marks/:key` | `documents.manage`, `legal.manage` | Enforces 14-digit FSSAI validation (`/^\d{14}$/`), `YYYY-MM-DD` expiry, flags `placeholder` & `expired` server-side; expired marks & non-preview placeholders never serve as valid on `/api/content/trust-marks`; audits `trust_mark.updated` |
| **P2.6 Trust Marks** | `POST /api/studio/trust-marks/:key/logo`, `DELETE /api/studio/trust-marks/:key/logo` | `documents.manage`, `legal.manage` | Validates PNG/JPG/WEBP magic bytes `<= 2 MB`, stores safe UUID logo in `/api/files/uploads/`, audits `trust_mark.logo_uploaded` & `trust_mark.logo_removed` |
| **P2.7 Support Escalation** | `POST /api/studio/chats/:id/escalate`, `PATCH /api/studio/chats/:id/escalation` | `chatbot.manage` | Preserves `chat_messages` transcript onto new/linked `support_tickets`, validates active staff assignee (`assigned_to`, `assigned_to_email`), updates `chat_sessions` (`escalated`, `escalation_status`, `ticket_numbers`) atomically via `withTx`, audits `chat.escalated` & `chat.escalation_updated` |

---

## 3. Verification Results

- **Unit & Security Suites (run after final code edit):**
  - `node --test server/tests/p2-cms-compliance.test.js server/tests/phase4-studio.test.js`: **12 / 12 PASS** (`0` failed, `0` skipped), including spoofed PDF rejection (`400`), private `/api/files/private/compliance/...` leak block (`404`), authorized download verification, expired/placeholder trust mark hiding, and transactional chat escalation.
  - `node --test server/catalog-logic.test.js server/tests/api-and-checkout.test.js server/tests/phase3-transactions.test.js server/tests/security.test.js server/tests/seed-guard.test.js`: **28 / 28 PASS** (`0` failed, `0` skipped)
  - `npm.cmd run lint`, `yarn.cmd --cwd frontend build`, `git diff --check`: **PASS**
- **Chromium Browser QA (`http://127.0.0.1:3199/studio`, `aaharnest_test`):**
  - Verified Legal editor + Preview toggle (`legal-edit-privacy`), Document Vault PDF upload & download button (`qa-cert.pdf`), Trust Marks 3-card layout + logo upload/removal (`qa-logo.png`, `10026999888777`), AI Chatbot ticket escalation (`TKT-261207-5B85`), and 390px mobile drawer/table responsiveness. Fixed pill comma serialization in `Care.jsx` and form reset key on `TrustMarkCard` in `Content.jsx` after UI review.


---

## 4. Remaining Deferred Items & Limitations

- **Gemini Multilingual AI Chatbot:** Intentionally deferred; chatbot continues rule-based intent classification (`support-repo.js`) with full human escalation & transcript handoff now active.
- **Safety Invariants Preserved:** `RAZORPAY_ALLOW_LIVE=false`, Argon2id + mandatory TOTP MFA, double-submit CSRF, SHA-256 audit log chain, and zero modifications to `main` or `aaharnest_staging`.
