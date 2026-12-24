# KitabOS — Phase 2 Gate Report

Date: 2026-12-23
Authorization: Waha tapped "Start Phase 2 reader + library local".
Scope honoured: local only. No GitHub push, no deploy, no spending/card, no real credentials, no Phase 3 commerce/payments/orders, no downloads (online reading only).

## What was built

- **Entitlements model** in the local JSON store: `{id, userId, bookId, source: 'admin_grant', grantedBy, grantedAt, revokedAt, revokedBy}` plus `readingProgress` `{id, userId, bookId, lastPage, bookmarks[], updatedAt}`. Migration-safe: a Phase 1 data file gains both collections on first Phase 2 start, and if the demo accounts exist with no entitlements yet, the demo grants are added once (verified against the existing `data/` dir: demo reader library = 2 books, page 5/12 + bookmarks [2,5], page 1/12).
- **Admin manual grant/revoke** (API + dashboard panel): admin picks a reader + a published book; duplicate active grant → 409; grants to admins and draft/hidden books rejected; revoke keeps history (`revokedAt/revokedBy`), re-grant creates a new record. UI and API label it a manual/test grant, **not a sale**. Admin stats now include active entitlements; `GET /api/admin/users` feeds the picker (no password hashes exposed).
- **My library** (`GET /api/library`, `#/library` page): entitled books only, cover, progress %, page x of y, continue reading; sorted by recent activity. Library isolation is per user.
- **Online PDF reader** (`#/read/<bookId>`, PDF.js `pdfjs-dist` canvas rendering, lazy-loaded chunk): page prev/next + page jump, zoom in/out, fullscreen, keyboard arrows (RTL-aware), fit-to-width on phone, progress bar, bookmark toggle + bookmark chips. Arabic RTL default, FR/EN toggle kept. Full PDF served only by `GET /api/books/:id/file` — anonymous 401, non-entitled reader 403, entitled reader/admin 200, `Content-Disposition: inline`, `Cache-Control: private, no-store`. No download button; the reader states honestly that screenshots/browser-level saving cannot be fully prevented.
- **Bookmarks + progress + resume**: `GET/PUT /api/books/:id/progress`, `POST /api/books/:id/bookmarks`, `DELETE /api/books/:id/bookmarks/:page`, all entitlement-checked and page-range validated, persisted server-side; reader saves progress (debounced) and resumes at the last page.
- **Book detail**: entitled reader (or admin) sees **Read now**; others keep the truncated free preview + disabled "Buying soon (Phase 3)" button. Catalogue/detail payloads carry an `entitled` flag for the current user.
- **Seed**: demo reader entitled to the first 2 published demo books with seeded progress/bookmarks, testable immediately after login.
- **Hash routing** added (`#/library`, `#/read/<id>`, `#/book/<id>`, `#/admin`) so reader/library URLs survive reload.
- **Bug found and fixed during visual proofing**: PDF text rendered with garbled glyph spacing under the Arabic RTL page — the canvas inherited RTL direction. Fixed by forcing the canvas wrapper/canvas `dir="ltr"`; PDF.js standard fonts + CMaps are now served from `/pdfjs/…` for correct rendering of non-embedded-font PDFs. Screenshots re-taken after the fix show clean text.

## Verification (exact counts)

- **API tests: 20/20 pass** (`npm test`) = **12/12 Phase 1 regressions** + **8/8 new Phase 2 tests** (`tests/phase2.test.js`): seeded library (2 grants, page 5, bookmarks [2,5], 42%); library isolation (other reader empty, anonymous 401); full file 401 anonymous / 403 non-entitled / 200 entitled (12 pages) + admin 200; book-detail `entitled` flag true/false/anonymous; admin grant guards (401/403), validation (bad user/book 400), duplicate 409, grant → library + file 200, grants list all `admin_grant`; revoke → file 403 + library empty, revoke guard 403, unknown id 404, re-grant restores access; progress save/resume (page 7, 58%, bookmarks kept, library reflects it), invalid pages 400, non-entitled progress 403, anonymous 401; bookmarks add/idempotent/remove, invalid page 400, non-entitled 403.
- **Frontend build: PASS** (Vite; main JS 170.72 kB / gzip 54.77 kB, lazy Reader chunk 504.82 kB / gzip 151.47 kB incl. PDF.js, worker 1,271.92 kB, CSS 7.95 kB). Vite warns the Reader chunk exceeds 500 kB — accepted: it is lazy-loaded only when opening the reader.
- **Live local smoke: 9/9** (fresh temp data dir, server on :4311): `GET /` 200; health phase 2 + Atlas-not-connected label; demo reader login; library API 2 items; entitled file 200 PDF; non-entitled file 403; anonymous file 401; library page in headless Chrome shows entitled books + progress; reader route `#/read/<id>` renders the PDF canvas (900 px wide). Server stopped after smoke.
- **Screenshots: taken and visually checked** (headless Chrome via CDP): `docs/screenshots/store-desktop.png`, `library-desktop.png` (Arabic RTL, 42% + 8% progress), `reader-desktop.png` (resumed at page 5/12, bookmark chips, clean PDF text after the RTL-canvas fix), `reader-mobile.png` (390 px width).
- **Existing-data migration check**: server started once against the real Phase 1 `data/` dir; demo reader library returned the 2 seeded grants with progress. Server stopped.

## Mock / not connected (labelled honestly)

- **Database: local JSON file store.** MongoDB Atlas is NOT connected (no credentials). Entitlement/progress shapes mirror PHASE0_PLAN §6 for a later Mongoose swap.
- **Manual grants are not sales.** No cart, orders, coupons, or payments exist; the buy button is disabled and labelled Phase 3. Entitlement `source` is `admin_grant` only until Phase 3 adds order-based grants.
- No email provider, no password reset, no author portal.
- Demo books are generated sample PDFs; demo passwords are local-only and documented in README.

## Unverified / remaining

- Real phone/tablet check by Waha (headless Chrome desktop + 390 px verified; his device unproven).
- MongoDB Atlas connection + Mongoose layer (needs his account/credentials via secure settings, never chat).
- Payment provider for MAD (Phase 3 decision; PayPal does not support MAD per YouCan's warning).
- Large real-world PDFs (100+ MB, scanned/image books), Arabic-text PDFs, and EPUB — untested/out of MVP scope. Reader downloads the full PDF to the browser (range/stream disabled); very large files will be slow until range serving + object storage arrive.
- Piracy reduction only: entitlement-checked access + no download button; screenshots/browser saving cannot be fully prevented.

## Proposed Phase 3 (needs Waha's approval — not started)

Commerce, local only: cart, orders with price/title snapshots (integer centimes), coupons, manual/mock payment (bank-transfer reference + admin confirmation recorded with who/when), entitlement granted only after verified/manual-confirmed payment (`source: 'order'`), refund revokes entitlement, order history for readers + admin orders panel, mock order emails labelled not connected until a provider is chosen, tests for order lifecycle + grant-on-payment + refund-revoke, build + smoke + screenshots, stop at gate. Still no deploy/push/spending; a real MAD payment gateway stays a separate verified decision.
