# KitabOS — Phase 3 Gate Report

Date: 2026-12-23
Authorization: Waha tapped "Start Phase 3 commerce local".
Scope honoured: local only. No GitHub push, no deploy, no spending/card, no real payment gateway or credentials, no Phase 4 authors. **Payment is manual/mock only** — no gateway is connected, no real money moves, and this is labelled in the UI (cart, checkout, orders, admin), the API (`gatewayConnected: false`), health endpoint, and mock emails. A real MAD gateway remains a later verified decision (PayPal does not support MAD per YouCan's warning).

## What was built

- **Cart** (`#/cart`, per logged-in reader): add/remove, header count, subtotal in centimes. Server rules: duplicate → 409, already-owned → 409, book already in a pending order → 409, unpublished → 404, admin → 403, anonymous → 401.
- **Checkout** (`#/checkout`): items, coupon apply with server-side validation, totals, manual/mock payment warning + payment instructions (clearly-marked placeholder — no real bank details invented; admin can edit the text in the dashboard). Book detail now has **Buy now / Add to cart**; owned → Read now; pending order → badge + View my orders; anonymous → Log in to buy.
- **Orders**: created from cart or buy-now (`bookId`) with immutable item snapshots (bookId, title, author, priceCentimes at purchase), subtotal/discount/total in integer centimes MAD, status lifecycle `pending_payment → paid → refunded` plus `cancelled`, full history log (who/when/note). Reader order history (`#/orders`) with payment-reference submission and cancel-pending; admin orders panel (list with buyer, confirm payment, cancel, refund with reason), order stats (pending/paid/confirmed revenue).
- **Manual payment flow**: checkout creates a *pending* order and grants **no access**. Buyer submits a payment reference; admin confirms → order paid → entitlement `source: 'order'` (with `orderId`) per item. Double-confirm is idempotent (no duplicate entitlements, coupon not double-counted). Refund revokes only that order's entitlements (an `admin_grant` for the same book is untouched), records who/when/reason, and the buyer can buy again after refund. Cancel works only while pending; paid orders must be refunded.
- **Coupons**: admin CRUD (percent 1–100 or fixed centimes, expiry, max uses, active flag; code unique, delete blocked once used in orders — deactivate instead). Server-side validation at preview and checkout (invalid/inactive/expired/limit → 400).
- **Mock emails**: order-created, payment-reference-submitted, payment-confirmed and refund messages recorded in an admin-viewable outbox labelled `not_connected`. No provider is connected; nothing was sent, and the UI says so.
- **Seed**: coupons `WELCOME10` (10%, max 100, expires 2027-12-31) and `FIXED20` (2000 centimes), plus one pending demo order for the demo reader (maths book, 5900 centimes, reference `DEMO-REF-001`) so the admin panel is testable immediately. No paid demo order is seeded — confirming that pending order is how Waha tests the unlock. Demo reader library stays at the 2 Phase 2 grants. Existing Phase 2 data migrates automatically (verified against the real `data/` dir).

## Money decisions (documented + tested)

- Integer centimes only; snapshots immutable (price change after checkout does not alter the order — tested).
- Percent discount rounds **half-up** to the nearest centime (`Math.round`); fixed discount is exact; discount is capped at the subtotal (total never negative).
- Coupon `usedCount` counts **paid orders only**. A pending order *reserves* a use for the max-uses check (cannot oversubscribe); cancelling releases the reservation; refunding releases the counted use.
- **Free (0-total) orders are not auto-granted**: a 100%-coupon order stays `pending_payment` until an admin confirms, keeping one rule — access only after admin confirmation, never at checkout.
- Money-math proof: maths 5900 + maze 3900 = subtotal 9800; `WELCOME10` discount 980; total **8820 centimes (88.20 DH)**, reconciled to the centime in tests and smoke. Odd-centime rounding: 10% of 3333 → 333; 10% of 3335 → 334.

## Verification (exact counts)

- **API tests: 32/32 pass** (`npm test`) = **12/12 Phase 1 regressions + 8/8 Phase 2 regressions + 12/12 new Phase 3 tests** (`tests/phase3.test.js`): seed coupons/demo pending order with library still 2 and pending granting no access; cart rules (401/403/404/409s); checkout coupon math + cart cleared + no access while pending + coupon not yet counted; snapshot immutability; payment reference guards; admin confirm grants access + double-confirm idempotent; refund revokes + coupon released + re-buy allowed; cancel releases reservation + max-uses enforcement + paid cannot cancel; coupon CRUD validation (percent range, duplicate, expired, inactive, delete rules); discount cap + rounding; order isolation/guards/empty cart/buy-now double-buy block; free order pending-until-confirm; payment-instructions placeholder + admin edit + stats.
- **Frontend build: PASS** (Vite; main JS 191.02 kB / gzip 59.56 kB, lazy Reader chunk 504.82 kB / gzip 151.47 kB, CSS 9.41 kB; known Reader chunk-size warning accepted, lazy-loaded).
- **Live local smoke: 14/14** (fresh temp data): home, health phase 3 manual/mock, register, cart 2 books subtotal 9800, cart page, checkout manual/mock warning, checkout `WELCOME10` total 8820 pending, pending book blocked 403, payment reference, admin panel shows pending order, admin confirm → paid, library 2 order books, reader file 200, orders page paid. Servers stopped after.
- **Screenshots taken and visually checked** (headless Chrome, Arabic RTL): `docs/screenshots/cart-desktop.png`, `checkout-desktop.png` (manual/mock warning + placeholder instructions visible), `admin-orders-desktop.png` (pending orders KB-1001/KB-1002, confirm/cancel, stats), `orders-desktop.png`, `orders-mobile.png` (390 px, paid order 88.20 DH, Read now). Two visual bugs found and fixed before final screenshots: revenue 0 displayed as "free", admin status badge stretching full width.
- **Existing-data migration check**: server started once against the real Phase 2 `data/` dir; health phase 3, demo library still 2, demo pending order KB-1001 (5900) seeded, coupons WELCOME10/FIXED20 present. Server stopped.

## Mock / not connected (labelled honestly)

- **Payments: manual/mock only.** No gateway, no card, no real bank details anywhere — the instructions text is a placeholder the admin edits later. Confirming/refunding only changes local records; no money moves.
- **Email: mock outbox only** (`not_connected`), nothing sent.
- **Database: local JSON file store.** MongoDB Atlas NOT connected; order/coupon/cart shapes mirror PHASE0_PLAN §6 for a later Mongoose swap.
- Demo books/coupons/orders are sample data; demo passwords are local-only (README).

## Unverified / remaining

- Real phone/tablet check by Waha (headless desktop + 390 px verified; his device unproven).
- Real MAD payment gateway choice + provider verification (separate decision; PayPal does not support MAD).
- MongoDB Atlas + object storage for book files; email provider; password reset.
- Tax/VAT treatment, invoices/receipts, and Moroccan e-commerce legal review before real sales.
- Piracy reduction only, as before.

## Proposed Phase 4 (needs Waha's approval — not started)

Authors, local only: author role activation + onboarding (apply/approve), author dashboard (own books upload/edit within rights rules, own sales from paid orders), commission calculation per author (integer centimes, from paid orders minus refunds), payout records (manual/mock, admin marks paid with reference — no real transfer), author sales/earnings reports reconciled to orders, isolation tests (author sees only own books/sales), build + smoke + screenshots, stop at gate. Still no deploy/push/spending/real gateway.
