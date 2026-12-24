# Ebook CMS — Phase 0 Plan

Date: 2026-12-23
Status: Phase 0 approved by Waha 2026-12-23, and the §9 defaults were approved the same day — working name **KitabOS**, Waha's books first (authors Phase 4), PDF only, Arabic first, online reading only / no download. Phase 1 local build completed and verified 2026-12-23 (see docs/PHASE1_GATE.md). Phase 2 (reader + library) approved by Waha 2026-12-23, built and verified locally the same day (see docs/PHASE2_GATE.md). Phase 3 (commerce, manual/mock payment only) approved by Waha 2026-12-23, built and verified locally the same day (see docs/PHASE3_GATE.md). Free staging deployed 2026-12-23 (kitabos-staging.vercel.app, Vercel Hobby, ephemeral demo data). Phase 4 authors approved under Waha's overnight approval 2026-12-23, built/verified and redeployed to the same free staging (see docs/PHASE4_GATE.md). Still no spending, no card, no real gateway, no secrets in chat; GitHub/YouCan handled by the coordinator.
Origin: Waha's old hidden Enigma Crest product "Ebook-laravel CMS SCRIPT". This is an original build in Waha's MERN/JavaScript stack, not a copy of that script.

## 1. Product in one sentence

A trilingual (Arabic RTL / French / English) ebook store and reader where authors, teachers, coaches and small publishers upload books, sell them, and readers buy, keep them in a personal library, and read online.

Working name options (Waha decides): **KitabOS**, **Maktabati**, or reuse his existing **LiteLitLibrary** store name. Until decided, the project folder is `ebook-cms`.

## 2. Who it is for (first customer)

Primary: Moroccan and Arab authors, teachers and coaches who sell guides, courses-as-books, exam prep, religious/self-development books, and activity books — people who today sell PDFs manually through WhatsApp and bank transfer.

Secondary: Waha himself — his own books (for example the maze activity book) and KDP-adjacent digital products.

Not first: large publishers, DRM-heavy catalogues, audiobooks.

## 3. Business model (hypotheses to validate, not promises)

1. Sell own ebooks, keep the margin.
2. Author subscription for a store page and tools (test prices: 99 DH/month Starter, 199 DH/month Pro).
3. Commission on author sales (test range: 10–15%).
4. Paid setup/customisation for clients later.

Recommendation: own SaaS/store first, not reselling a script (piracy + support burden).

## 4. MVP scope

### In (Phases 1–3)
- Accounts: visitor, reader, author, admin. Secure login, roles.
- Catalogue: categories, search, book page (cover, description, author, price, language, pages, free preview).
- Admin/author upload: PDF book file + cover image, draft/published/hidden states.
- Reader: online PDF reader, personal library, bookmarks, reading progress, resume where you stopped.
- Commerce: cart, order, coupon, manual/mock payment first (bank transfer confirmed by admin, or external payment link), library access granted only after verified payment.
- Arabic RTL first-class, French and English UI. Prices in MAD, money stored as integer centimes.

### Out of MVP (later phases)
- EPUB reader (PDF first — honest limit), audiobooks, native mobile apps.
- Multi-tenant author sub-stores with own domains (data model keeps `storeId` from day one so this is possible later).
- Live payment gateway until a provider is chosen and tested (PayPal does not support MAD per YouCan's warning; YouCan Payment / CMI / Stripe availability must be verified, never assumed).
- DRM. Piracy can be reduced (private files, expiring signed links, buyer watermark, online-only reading), never eliminated — screenshots remain possible.
- Reviews, recommendations, affiliate system, print-on-demand.

## 5. Tech plan (Waha's stack)

- Frontend: React + Vite, responsive phone/tablet/desktop, RTL-aware.
- Backend: Node.js + Express API.
- Database: MongoDB + Mongoose.
- Files: local disk in development; S3-compatible private storage later. Book files are never public URLs.
- Reader: PDF.js in the browser, pages served only to entitled readers.
- Auth: hashed passwords, httpOnly session/JWT cookie, role checks on every protected route.
- Email: provider chosen later; order/library emails are not claimed working until tested live.
- Hosting: free/no-card staging only, with expiry stated upfront; no card without Waha's explicit approval.

## 6. Data model (first draft)

- `User` — name, email, passwordHash, role (reader/author/admin), language, status.
- `Store` — ownerId, name, slug, plan, commissionRate. (One store in MVP; ready for many.)
- `Category` — storeId, name {ar, fr, en}, slug.
- `Book` — storeId, authorId, categoryId, title {ar, fr, en}, description, coverFile, bookFile (private), previewPages, priceCentimes, currency, language, pageCount, status (draft/published/hidden), rightsConfirmed.
- `Order` — buyerId, items[] with price/title snapshots, totalCentimes, status (pending/paid/failed/refunded), paymentMethod, paymentReference, paidAt.
- `Entitlement` — userId, bookId, orderId, grantedAt, revokedAt. The library = entitlements. Access checks entitlement, never just "has an account".
- `ReadingProgress` — userId, bookId, lastPage, bookmarks[], updatedAt.
- `Coupon` — code, type, value, limits, expiry.
- `Payout` (Phase 4) — authorId, amountCentimes, status, period. Author earnings are computed from paid orders minus commission and refunds; "sold" never automatically means "paid out".

Money rules: integer centimes only; order items snapshot the price at purchase; refunds revoke entitlement; manual payment confirmation is an admin action recorded with who/when.

## 7. Security and rights rules

- Only sell books the uploader has rights to; author must tick rights confirmation; takedown process for complaints.
- Upload validation: file type, size limit, cover image checks; book files stored privately.
- Signed, short-lived file access; entitlement checked server-side on every page/file request.
- Rate limiting on login; no secrets in chat or in the repo; `.env.example` only.
- Buyer watermark on downloaded copies if downloads are ever enabled (MVP: online reading only, download optional per book, default off).

## 8. Phases and gates

- **Phase 0 (this plan):** product, customer, scope, model, risks. Gate: Waha approves decisions in §9.
- **Phase 1 — Core store:** auth/roles, admin, categories, book upload (PDF+cover), storefront, search, book page with preview. Local build + tests + screenshots. Gate before Phase 2.
- **Phase 2 — Reader & library:** entitlements, PDF reader, bookmarks, progress, resume. Gate.
- **Phase 3 — Commerce:** cart, orders, coupons, manual/mock payment, admin payment confirmation, library grant, order emails (mock until provider chosen). Gate.
- **Phase 4 — Authors:** author onboarding, author dashboard, sales/commission reports, payout records. Gate.
- **Phase 5 — Launch readiness:** Arabic RTL polish, security audit, analytics, free staging deploy (no card), phone check by Waha, payment-provider decision. Gate before any public launch or publishing.

Each phase: local first, honest test counts, mock integrations labelled not connected, stop at the gate for Waha's approval. No GitHub push, deploy, or spending without his explicit go-ahead (new repo would be private by default).

## 9. Decisions needed from Waha at the Phase 0 gate

1. Name: KitabOS / Maktabati / LiteLitLibrary / other?
2. First seller: your own books first, or open to other authors from the start?
3. PDF only for MVP (EPUB later) — OK?
4. Main language first: Arabic, French, or English?
5. Reading only online, or allow buyer download too?

## 10. Honest risks

- Payments in MAD are the main blocker; manual confirmation is the safe MVP path.
- Storage/bandwidth costs grow with catalogue size; free hosting is demo-grade.
- Copyright complaints need a fast takedown habit from day one.
- A reader that feels slow on phones kills the product; phone testing is a gate, not an afterthought.
