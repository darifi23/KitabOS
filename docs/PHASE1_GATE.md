# KitabOS — Phase 1 Gate Report

Date: 2026-12-23
Authorization: Waha approved defaults (working name KitabOS, his books first / authors Phase 4, PDF only, Arabic first, online reading only) and "start Phase 1 local".
Scope honoured: local only. No GitHub push, no deploy, no spending/card, no real credentials, no Phase 2 reader/library, no commerce/payments.

## What was built

- **API (Node + Express):** auth (register/login/logout/me), roles reader/admin (author reserved), admin stats, categories CRUD, admin book upload/edit-status/delete, public catalogue with search + category/language filters, book detail, cover serving, truncated-PDF preview, admin-only full-file endpoint.
- **Frontend (React + Vite):** storefront, book detail with preview iframe, login/register, admin dashboard (stats, categories, add-book form with PDF/cover upload + rights checkbox, book list with status switch). Arabic RTL default, FR/EN toggle persisted, responsive layout.
- **Security basics:** scrypt password hashing, HMAC-signed httpOnly session cookie, server-side role checks, login rate limit (10 failures/10 min), upload magic-byte + size validation (PDF 20 MB, cover PNG/JPEG 2 MB), rights confirmation required, book PDFs stored in `data/private/` outside static serving, prices integer centimes MAD.
- **Seed demo data:** admin + reader demo accounts, 4 categories, 4 published books (generated 12-page sample PDFs via pdf-lib, CSS covers), 1 draft + 1 hidden book.

## Verification (exact counts)

- **API tests: 12/12 pass** (`npm test`, node:test, temp data dir). Coverage: health/Atlas-not-connected label; storefront shows only 4 published of 6 seeded; search + language + category filters; admin login + wrong-password 401; reader login, register forces reader role (role injection ignored), duplicate email 409; role guard 401 anonymous / 403 reader on admin routes; draft detail+preview 404 public, 200 admin; preview PDF is exactly 3 pages of the 12-page book, full file 401 anonymous / 403 reader / 200 admin with 12 pages; category create/patch/delete + 409 when books exist; upload rejects non-PDF, missing rights confirmation, non-integer price, reader upload 403; full upload→storefront→preview(2 of 8 pages)→hide→delete cycle; logout/invalid session.
- **Frontend build: PASS** (`npm run build`, Vite: 28 modules, JS 161.78 kB / gzip 51.95 kB, CSS 6.25 kB).
- **Live local smoke: 6/6** (server on :4310 serving API + built frontend): `GET /` 200 with Arabic title, `/api/health` 200, `/api/books` 200, `/api/categories` 200, preview 200 `application/pdf`, full-file anonymous 401. Server stopped after smoke.
- **Screenshots: NOT taken** — no headless browser (chromium/chrome) is installed on this machine. Stated plainly rather than faked.
- **npm audit: could not verify** — the audit endpoint returned an error. Note: multer was upgraded 1.x → 2.x during the build after npm flagged 1.x vulnerabilities.

## Mock / not connected (labelled honestly)

- **Database: local JSON file store.** No local `mongod` exists on this machine and MongoDB Atlas is NOT connected (no credentials used). Data model mirrors PHASE0_PLAN §6 (storeId kept for future multi-tenancy).
- Buy button is disabled and labelled "Buying soon (Phase 3)" — no cart, orders, or payments exist.
- No email provider, no password reset, no reader/library/entitlements.
- Demo books are generated sample PDFs, not real catalogue content; demo passwords are local-only and documented in README.

## Unverified / remaining

- Real phone/tablet check by Waha (responsive CSS is in place but unproven on his device).
- MongoDB Atlas connection + Mongoose layer (needs his account/credentials via secure settings, never chat).
- Payment provider for MAD (Phase 3 decision; PayPal does not support MAD per YouCan's warning).
- EPUB, downloads, DRM — out of MVP by design; preview truncation verified, piracy reduction only.

## Proposed Phase 2 (needs Waha's approval — not started)

Reader & library, local only: entitlements model, "my library" page, online PDF reader (PDF.js) serving pages only to entitled readers, bookmarks + reading progress + resume, admin manual entitlement grant (so Waha can test reading before payments exist in Phase 3), tests for entitlement enforcement (non-entitled reader blocked), build + smoke, stop at gate. Still no deploy/push/spending.
