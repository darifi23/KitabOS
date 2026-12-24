# KitabOS — Phase 4 Gate Report (Authors)

Date: 2026-12-23 (overnight)
Authorization: Waha's overnight approval 2026-12-23 22:24 (until tomorrow) — build Phase 4, redeploy free staging only, stop if a card is asked. Scope honoured: **no card asked or added, nothing charged, no ads/domain, no deletions, no real charges, no secrets in chat/code, no GitHub push by this chat** (coordinator handles public repo + YouCan listing; code left push-ready).

## Live staging

- **URL: https://kitabos-staging.vercel.app** (same Vercel Hobby free project `kitabos-staging`)
- Deployment `dpl_13iUV35DfFXytdzzJJexMhrzBX2J` — **READY**, production target, alias `kitabos-staging.vercel.app` verified in the deployment record. Build: `npm install --ignore-scripts`, `npm run build`, output `client/dist` (18 source files uploaded by SHA1 reference; `package-lock.json` not uploaded, same as the Phase 3 staging deploy).
- Storage remains **ephemeral `/tmp` demo data** (re-seeded on cold start, not shared between instances). Demo accounts are public test-only. Payment + payouts manual/mock, Atlas/email not connected.

## Decisions (documented)

1. **Commission**: platform default **15%**, admin-configurable globally (`settings.commissionPercent`) or per author (override, `null` = global). Rate at payment-confirmation time is snapshotted per ledger entry; later changes never rewrite past earnings.
2. **Publishing**: authors create **drafts** and submit for review (`reviewState: in_review`); **only admin publishes** (rights/quality gate). Authors may hide their own published book and delete their own drafts.
3. **Payout minimum**: **50 DH (5000 centimes)**, admin-configurable.
4. **No bank details collected**: onboarding/profile payout note is free text and long digit runs (account-number-like) are rejected server-side.
5. Admin/platform-owned books earn no author ledger entry (platform keeps the sale). Authors cannot buy their own book.

## Money rules + worked examples (integer centimes, reconciled in tests)

- Coupon discount allocated across **all** order items proportionally to gross price, largest-remainder method — shares sum to the order discount exactly. `net = gross − discountShare`; `commission = round-half-up(net × rate / 100)`; `earning = net − commission`.
- Ledger entries post **only when an order becomes paid** (admin manual confirmation), one per author-owned item, snapshotting `authorId` from the order item. Pending/cancelled earn nothing. Refund appends exact negative `refund_reversal` entries; history is never rewritten. Double-confirm/double-refund are idempotent (no double posting).
- Balance = Σ ledger earnings − Σ paid mock payouts. Available = balance − Σ requested payouts (clamped ≥ 0), so requests reserve funds and a payout can never exceed earnings; admin pay re-checks balance, double-pay returns 409. If a refund lands after a payout, balance can go negative (owed back, offset by future earnings) and requests stay blocked until it recovers.
- **Seed example**: demo paid order habit 4900 + marketing 7900 = 12800 gross, no coupon; commission 15% = 735 + 1185 = **1920**; author earns 4165 + 6715 = **10880**; seeded mock payout 5000 → **balance 5880 centimes (58.80 DH)**.
- **Coupon example (tested)**: author book 10000 + habit 4900 = 14900, `WELCOME10` −1490 allocated 1000/490, nets 9000/4410 (sum 13410 = order total), commission 1350/662 (661.5 half-up), earnings **7650 + 3748**. Refund reversed exactly −11398 and earnings returned to the seed figure.

## What was built

- **Onboarding**: reader applies (pen name, bio, payout note), duplicate-pending 409, admin approve/reject with note; approval promotes the same account to `author`, keeping the reader library. Re-apply after rejection allowed.
- **Author dashboard** (`#/author`, AR RTL default FR/EN, mobile-friendly): balance/earnings/sales/commission stats, own books with per-book sales + earnings, add-book upload (PDF + cover, rights confirmation, always draft), submit-for-review, hide/delete own, earnings ledger table, mock payout request + history.
- **Admin**: author applications panel, authors overview with balances, global commission/payout-minimum settings, per-author commission override API, mock payout pay/reject, stats now include authors/pending applications/requested payouts. Book list shows review state + author.
- **Isolation**: authors see/edit only own books/sales/earnings (others 404), cannot confirm orders, approve applications, or pay themselves (403); reader/admin guards unchanged.
- **Seed**: demo author `author@kitabos.local` (public test-only, README) owning the first two published demo books, seeded paid demo order from a login-disabled demo buyer, earnings ledger, one `paid_mock` payout of 5000. Demo reader library (2) and pending order KB-1001 untouched. Existing Phase 3 data migrates automatically (verified on the real local `data/` dir: author books 2, earnings 10880, balance 5880).

## Verification (exact counts)

- **Tests 44/44 pass** (`npm test`) = **32/32 regressions** (12 Phase 1 + 8 Phase 2 + 12 Phase 3; one Phase 2 seed assertion updated because the Phase 4 seed legitimately adds `order`-source entitlements) + **12/12 new Phase 4** (`tests/phase4.test.js`): seed dashboard figures, onboarding approve/reject/bank-details-rejected, isolation, author draft→submit→admin-publish + own-buy block, allocation/rounding units, pending-earns-0 + coupon sale reconciled, refund reversal, payout min/available/reserve/pay/double-pay, payout reject + settings, per-author commission override, admin overview reconciliation + platform-book no-entry.
- **Frontend build PASS** (main JS 207.90 kB / gzip 62.96 kB, lazy Reader 504.82 kB, known chunk warning accepted).
- **Local smoke**: fresh-data server — health phase 4, author login, dashboard (2 books, earnings 10880, balance 5880, ledger 2), reader library 2, reader pending order KB-1001 intact, 4 published books. Real-data migration smoke: same author figures after upgrade. Servers stopped.
- **Screenshots: NOT taken this phase** — headless Chrome in this VM refuses to start (`Hatch WebGL domain policy is required for browser startup`, also `/tmp` was 89% full). Stated plainly rather than faked; author UI is build-verified and API-verified, and Waha's phone check on staging is the visual proof.
- **Live checks**: deployment READY + alias verified; `GET /` 200, `GET /api/health` 200 (`phase: 4, staging: true, gatewayConnected: false`, ephemeral warning), `GET /api/books` 200 with demo catalogue. **Live POST login verification still needs approval/retry**: three author-login POST attempts from this VM timed out (60–150 s, approval timeouts) through the machine proxy — the same slow-POST behaviour documented in STAGING_GATE.md, while GETs answer in ~1–2 s and Vercel runtime logs show no errors for the deployment. Author login/dashboard figures are verified locally and by tests; Waha's phone login (direct connection) or a fresh approval to retry proves it live.

## Mock / not connected (labelled honestly)

- **Payments manual/mock** (Phase 3) and **payouts manual/mock records** — no gateway, no payout rails, no real money, no bank details stored.
- **Database local JSON**; staging ephemeral `/tmp`. MongoDB Atlas + object storage NOT connected. Email mock outbox only, no password reset.
- Demo author/buyer/books/orders/payout are sample data; demo passwords public test-only (README), must be removed/rotated before any real launch.
- Tax/VAT, invoices, author contracts/KYC, Moroccan e-commerce legal review still needed before real sales/payouts.

## Push-ready checklist (coordinator: GitHub + YouCan)

- [x] README current (Phase 4, demo author, money rules, honest limits)
- [x] `.gitignore` covers `node_modules/`, `client/dist/`, `data/`, `.env`, `*.log`
- [x] `.env.example` present, placeholder only, no real secrets
- [x] Secret scan clean (no API keys/tokens/connection strings in source/docs; demo passwords are public test-only and labelled as such)
- [x] No push performed by this chat; staging redeployed free only

## Proposed Phase 5 (needs Waha's approval after the overnight window)

Launch readiness: persistent database + object storage decision (Atlas/S3, credentials entered by Waha in host settings only), real MAD payment-provider verification, email provider + password reset, author contracts/tax review, security audit, remove/rotate demo accounts, Waha phone verdict on author dashboard. Still no spending/card/domain without his explicit approval.
