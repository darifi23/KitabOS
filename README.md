# KitabOS — Ebook CMS (Phase 5A database adapter + free staging)

Original MERN ebook store + online reader for Moroccan/Arab authors, teachers, coaches and small publishers. Arabic RTL default, French/English toggle, prices in MAD stored as integer centimes.

**Status: Phase 5A (MongoDB Atlas adapter) built and verified locally (2026-12-24), staging https://kitabos-staging.vercel.app** (Vercel Hobby free, no card) **still in demo mode until `MONGODB_URI` is set** — see [docs/ATLAS_SETUP.md](docs/ATLAS_SETUP.md). **Payments and author payouts are manual/mock only — no gateway connected, no real money moves, no bank details collected.** Gate reports: [Phase 5A](docs/PHASE5A_GATE.md) · [Phase 5 plan](docs/PHASE5_PLAN.md) · [Phase 4](docs/PHASE4_GATE.md) · [Staging](docs/STAGING_GATE.md) · [Phase 3](docs/PHASE3_GATE.md) · [Phase 2](docs/PHASE2_GATE.md) · [Phase 1](docs/PHASE1_GATE.md) · [Plan](docs/PHASE0_PLAN.md)

## Phase 5A database (Atlas when configured, demo otherwise)

- `MONGODB_URI` **set** → all app data (users, categories, book metadata, entitlements, progress, cart/orders, coupons, author applications, earnings ledger, payouts, settings, email outbox) persists in **MongoDB Atlas** (official driver, write-through on every save, response sent only after the write lands). **No demo accounts/books are seeded**; the first registration with `ADMIN_EMAIL` becomes admin (only while no admin exists). Admin backup export: `GET /api/admin/export` (Atlas free has no backups).
- `MONGODB_URI` **unset** → demo mode: ephemeral JSON store + demo seed, labelled `store:"json-ephemeral"`, `atlasConnected:false` in `/api/health` and in the UI banner.
- URI set but Atlas unreachable → health **503** `ok:false`, API blocked — **never** a silent fallback to ephemeral storage pretending persistence.
- **PDF/cover files still live on local/ephemeral disk until Phase 5B** (Backblaze B2): metadata persists, files do not yet. Setup steps for the owner: [docs/ATLAS_SETUP.md](docs/ATLAS_SETUP.md).

## Free staging (phone test only)

**https://kitabos-staging.vercel.app** — Vercel Hobby (free, no card asked
or charged), deployed 2026-12-23, live checks 25/25 (see
[docs/STAGING_GATE.md](docs/STAGING_GATE.md)). One origin: `vercel.json`
rewrites to `api/index.js`, which runs the same Express app and serves the
built frontend + PDF.js assets; session cookie is `SameSite=Lax; Secure`.

**Ephemeral warning:** staging data (JSON store, private PDFs, covers,
admin uploads) lives in `/tmp` and is re-seeded with demo data on cold
start. Accounts/orders/progress/uploads can reset at any time and are not
shared between instances. Demo logins below are public test-only, payment
is manual/mock with placeholder instructions — no real money or customer
data. Phone test: reader login → library (2 books) → read/resume; buy with
coupon `WELCOME10` → pending/locked; admin login → confirm → unlocked.

## Run it (local only)

```bash
cd ~/workspace/ebook-cms
npm install
npm run build   # build the React frontend
npm start       # API + built frontend on http://localhost:4000
```

For frontend development with hot reload, run both:

```bash
npm run dev         # API on :4000
npm run dev:client  # Vite on :5173 (proxies /api and /pdfjs to :4000)
```

Tests: `npm test` (49 API tests: 44 Phase 1–4 regressions + 5 Phase 5A database, temp data dir — your demo data is untouched; Atlas adapter tested against a faithful in-memory fake driver, real Atlas proof after `MONGODB_URI` is set).

## Demo logins (local + staging demo only — never use in production)

| Role | Email | Password |
|---|---|---|
| Admin | `admin@kitabos.local` | `Admin123!` |
| Reader | `reader@kitabos.local` | `Reader123!` |
| Author | `author@kitabos.local` | `Author123!` |

Demo data seeds automatically on first start: 4 categories, 4 published demo books (generated sample PDFs, CSS covers), 1 draft and 1 hidden book. **The demo reader already owns 2 demo books** (manual admin grant, not a sale) — one at page 5/12 with bookmarks — so log in as the reader and open **مكتبتي / My library** to test reading immediately. Phase 3 adds demo coupons **`WELCOME10`** (10% off) and **`FIXED20`** (20 DH off) plus **one pending demo order** for the demo reader (maths book, reference `DEMO-REF-001`): log in as admin, open **الطلبات / Orders**, confirm it, and the book unlocks in the reader's library. Phase 4 adds the **demo author** owning the first two published demo books, a seeded **paid demo order** (49 + 79 = 128 DH) generating earnings at 15% commission (author earns 108.80 DH), and one **mock payout of 50 DH** already recorded — log in as author, open **لوحة المؤلف / Author dashboard**: available balance **58.80 DH**, above the 50 DH minimum, so a mock payout request works immediately. Data lives in `data/` (git-ignored); delete that folder to re-seed. Existing Phase 1/2/3 data is migrated automatically.

## What Phase 4 adds (authors, commission, mock payouts)

- **Onboarding**: a reader applies with pen name + bio + payout note (**no bank details collected** — long digit runs are rejected); admin approves/rejects. Approval turns the same account into an author, keeping the reader library.
- **Author dashboard** (`#/author`): own books (upload PDF + cover with rights confirmation — always a **draft**, submit for review, **only admin publishes**), own sales from **paid orders only**, earnings ledger, balance, mock payout request + history. Authors see/edit only their own books/sales, cannot buy their own book, and cannot confirm orders or approve themselves.
- **Commission**: platform default **15%**, admin-configurable globally or per author; the rate at payment-confirmation time is snapshotted into each ledger entry. Coupon discounts are allocated across order items proportionally (largest-remainder, shares sum exactly), commission rounds half-up to the centime, `earning = net − commission`. Pending/cancelled orders earn nothing; a refund appends negative reversal entries. Admin/platform-owned books earn no author entry.
- **Payouts are manual/mock records only** (minimum **50 DH**): author requests, admin records a mock payment with a reference — no real money moves. Requests reserve the balance, double-pay is blocked, and a payout can never exceed available earnings.
- Admin panel gains author applications, authors + commission settings, and mock payout approval.


## What Phase 3 adds (commerce, manual/mock payment)

- **Cart + checkout** (`#/cart`, `#/checkout`): add/remove, coupon apply, totals in centimes. Owned books and books already in a pending order cannot be bought again.
- **Orders** (`#/orders`): checkout creates a **pending** order with price/title snapshots — **no access is granted at checkout**. Buyer submits a payment reference; admin confirms in the dashboard and only then the book unlocks (`entitlement source: 'order'`). Double-confirm is safe; refund revokes access and records who/when/reason; pending orders can be cancelled.
- **Coupons**: admin CRUD (percent/fixed, expiry, max uses, active). Usage counts paid orders only; pending orders reserve a use. Percent discounts round half-up to the centime and never exceed the subtotal. Even a 0 DH (100% coupon) order needs admin confirmation — one rule, no auto-grant.
- **Payment instructions** are a clearly-marked placeholder (no real bank details) that the admin can edit in the dashboard. **Mock email outbox** in admin shows order/payment messages labelled `not_connected` — nothing is sent.
- Book detail: **Buy now / Add to cart**, owned → Read now, pending → View my orders.

## What Phase 2 adds

- **Entitlements**: a reader can read a book only with an active entitlement (or as admin). Model: `userId, bookId, source (admin_grant for now), grantedBy, grantedAt, revokedAt, revokedBy`.
- **Admin manual grant/revoke**: in the admin dashboard, pick a reader + a published book to grant; revoke from the grants list. Clearly labelled a test grant, **not a sale** — payments come in Phase 3.
- **My library** (`#/library`): entitled books with cover, progress %, continue reading.
- **Online reader** (`#/read/<bookId>`): PDF.js canvas rendering, page navigation + page jump, zoom, fullscreen, keyboard arrows, mobile-friendly fit-to-width, Arabic RTL UI (canvas forced LTR so PDF text renders correctly). Book detail shows **Read now** for entitled readers; others keep the free preview + disabled buy button.
- **Bookmarks + progress + resume**: last page and bookmarks saved server-side per user/book; reopening resumes where you stopped.
- **Access control**: full PDF only from the authenticated entitlement-checked endpoint — anonymous 401, non-entitled reader 403, entitled/admin 200. No download button (online reading only, per approved defaults).

## What Phase 1 includes

- Auth + roles (reader/admin; author role reserved for Phase 4), scrypt password hashing, httpOnly signed session cookie, login rate limit.
- Admin dashboard: stats, categories CRUD, book upload (PDF + optional PNG/JPEG cover), draft/published/hidden states, edit status/price, delete.
- Storefront: search, category + language filters, book detail page with free preview.
- Preview is a truncated PDF (first pages only, generated server-side); the full PDF is never public.
- Upload validation: PDF/cover magic bytes, size limits (20 MB PDF / 2 MB cover), rights confirmation required, integer-centime prices.
- Responsive phone/tablet/desktop, Arabic RTL first.

## Honest limits (not connected / not built yet)

- **Database**: Atlas adapter ready (Phase 5A) but **not connected on staging yet** — it activates when the owner pastes `MONGODB_URI` + `ADMIN_EMAIL` into Vercel env (docs/ATLAS_SETUP.md). Until then staging is ephemeral demo data. Book **files** remain ephemeral until Phase 5B storage.
- **Payments are manual/mock only**: no gateway is connected and no real money moves — admin confirmation only changes local records. A real MAD gateway (PayPal does not support MAD) is a separate verified decision. Manual admin grants remain a test tool, not sales.
- **Piracy cannot be fully prevented**: no download button and entitlement-checked file access reduce it, but screenshots and browser-level saving remain possible — the reader says this honestly.
- No real email (mock outbox only), no password reset. Author payouts are mock records — real payout rails, tax/KYC and author contracts are launch decisions, not built. Staging is ephemeral demo-only (above); production needs a real database/object storage, a verified MAD payment gateway, and legal/tax review.
- Reader verified in headless Chrome (desktop + phone width, screenshots in `docs/screenshots/`) and live staging checks 25/25, but not yet on Waha's real phone — that test is next.

Rules: phase-by-phase with Waha's approval at each gate; local first; no secrets in chat; only sell books with confirmed rights.
