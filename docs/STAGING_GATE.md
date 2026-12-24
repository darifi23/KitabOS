# KitabOS — Free Staging Gate Report (phone test)

Date: 2026-12-23
Authorization: Waha tapped "Free staging first, I test on phone".
Scope honoured: deployed ONLY to his existing Vercel account. **Plan: Hobby (free). No card was asked for or added, nothing was charged, no domain bought, no GitHub push, no Phase 4.**

## Live staging

- **URL: https://kitabos-staging.vercel.app**
- Project: `kitabos-staging` (new, on Waha's existing Vercel Hobby team)
- Deployment: `dpl_Geri4ktNxCprJ1Axua9VMujxdw45` — **READY**, production target,
  alias `kitabos-staging.vercel.app` (actual assigned alias, verified live)
- Build on Vercel: `npm install --ignore-scripts`, `npm run build` (Vite),
  output `client/dist`, Node 24.x. (`package-lock.json` was not uploaded —
  the connector's per-file argument limit — so install resolved the
  `package.json` version ranges fresh; build + live checks passed.)
- `SESSION_SECRET` is set as an **encrypted** Vercel project env var
  (production + preview), generated for staging, never printed or stored
  in the repo. If it were absent, `api/index.js` would generate an
  ephemeral per-instance secret instead of using the public local-dev
  default. `KITABOS_STAGING=1` is also set.

## Topology (one origin)

- `vercel.json` rewrites every path to `api/index.js?__path=/...`
  (function `maxDuration` 60, `includeFiles` covers `client/dist/**` and
  the PDF.js `standard_fonts` + `cmaps`).
- `api/index.js` restores the original path and delegates to the same
  Express app used locally (`server/app.js`), which serves `/api/*`,
  `/pdfjs/*` assets and the built frontend same-origin.
- Same-origin => the httpOnly session cookie works with
  `SameSite=Lax; Secure` on HTTPS (Secure only set behind HTTPS/staging,
  never on local http). Verified live in the login `Set-Cookie`.
- Hash routes (`#/library`, `#/read/...`) are client-side; refresh/deep
  link serves the app shell from the same origin.
- A visible staging/demo banner (AR/FR/EN) states: test staging only,
  demo data/accounts are ephemeral and may reset, payment is
  manual/mock — no real money.

## Storage: ephemeral, staging-only — read this

The JSON store, private book PDFs, covers and any admin uploads live
under **`/tmp/kitabos-data`** on Vercel, seeded with demo data on cold
start (seed is idempotent; demo IDs are deterministic so a session
cookie resolves across instances).

- **Data resets on cold start/redeploy and is not shared between
  instances.** Accounts, orders, progress, uploads and coupon usage
  created on staging can disappear or reappear as the fresh demo seed.
  This is for Waha's phone test only — **not for real customers.**
- Demo admin/reader accounts are **public test-only** (README). Payment
  is manual/mock with placeholder bank instructions; confirming an
  order only changes ephemeral records. No real money, no real data.
- MongoDB Atlas is NOT connected; email is the mock outbox only.
  `/api/health` reports `staging: true`, `gatewayConnected: false`,
  Atlas-not-connected and the ephemeral-storage warning.

## Verification (exact counts)

- **Local tests after adaptation: 32/32 pass** (`npm test` — Phase 1+2+3,
  unchanged local behaviour). One seed regression introduced during
  cold-start optimisation was caught by these tests and fixed before
  redeploy.
- **Frontend build: PASS** locally and on Vercel.
- **Local serverless-handler smoke: 10/10** (simulated `__path` rewrite,
  `/tmp` data: home, health, books, anon file 401, reader login + Secure
  cookie, library 2, entitled file 200, PDF.js font + cmap 200).
- **Live checks on https://kitabos-staging.vercel.app: 25/25 pass**
  - Basic: `GET /` 200 + app shell, JS/CSS assets 200, `/api/health` 200
    (`staging: true`, `gatewayConnected: false`, Atlas labelled),
    `/api/books` 200 with 4 published demo books, demo reader login 200
    with `Secure; HttpOnly` cookie, demo library = 2 books, entitled
    file 200 PDF, anonymous file 401, PDF.js standard font + cmap 200,
    lazy Reader chunk 200.
  - Commerce journey with a disposable registered buyer: register 201 →
    add maths (5900) + maze (3900) to cart → subtotal 9800 → checkout
    `WELCOME10` → order **pending, total 8820 centimes (88.20 DH)** →
    book file **403** while pending → submit payment reference 200 →
    admin login → confirm 200 → buyer library contains both books →
    unlocked file 200 PDF.
  - The seeded demo pending order (`DEMO-REF-001`) was **left pending**
    for Waha's own unlock test.
- Note: early live POSTs through this machine's proxy were very slow
  (10–60s+, also seen against other staging apps and an external echo
  service); the final 25/25 run completed at ~0.5s per request. Phone
  browsers connect directly and should not see the proxy delay, but a
  cold start can still take a few seconds.

## Phone test steps for Waha

1. Open **https://kitabos-staging.vercel.app** on your phone.
2. Log in as reader (`reader@kitabos.local` / `Reader123!`) →
   **مكتبتي / My library** has 2 books → open one, read, bookmark,
   close and reopen — it resumes where you stopped.
3. Buy a book you don't own (e.g. maths + maze), apply coupon
   **`WELCOME10`** at checkout → order is **pending**, book still locked.
   Submit any payment reference on the order page.
4. Log out, log in as admin (`admin@kitabos.local` / `Admin123!`) →
   **الطلبات / Orders** → confirm the payment → log back in as reader:
   the book is now in the library and opens.
5. Also try confirming the seeded demo pending order the same way.
6. Send a screenshot + tell me what feels slow or unclear.

## Limitations (honest)

- Ephemeral `/tmp` data/uploads: resets on cold start/redeploy, not
  shared between instances. Demo accounts are public test-only.
- Manual/mock payment only — no gateway, placeholder bank instructions,
  no real money. A real MAD gateway is still a separate verified
  decision (PayPal does not support MAD).
- MongoDB Atlas + object storage not connected; email mock outbox only;
  no password reset; tax/invoice/legal review still needed before any
  real sale.
- Not yet checked on Waha's real phone — that is the point of staging.
- No GitHub push; code lives in `~/workspace/ebook-cms/` only.
