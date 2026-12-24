# KitabOS — Phase 5A Gate: MongoDB Atlas database adapter

Date: 2026-12-24. Approved defaults: Atlas M0 new cluster, B2 later,
manual transfer + YouCan Pay later, Brevo later, host decision in 5E,
keep KitabOS, own books first, payouts from cleared funds. **5A only.**

## What was built

- **Adapter** (`server/mongo-store.js`, official `mongodb` driver — chosen
  over Mongoose as least-risk: Phase 1–4 code runs on an in-memory `db`
  object + `store.save()`; the adapter keeps that exact contract and
  write-through-persists every save to Atlas. All money/entitlement/
  ledger/idempotency rules unchanged, integer centimes kept.)
  - Collections: users, categories, books (metadata), entitlements,
    readingProgress, cartItems, orders, coupons, emailOutbox,
    authorApplications, authorProfiles, earningsLedger, payouts,
    + `meta` (store/settings). Database name from URI path, else `kitabos`.
  - Serverless-safe: one cached MongoClient per URI per instance,
    `maxPoolSize 5`, 8 s server-selection timeout.
  - A mutating API response is sent only after the Atlas write flushes;
    a failed write answers **500 "NOT saved"**, never fake success.
  - Instance copies reload from Atlas when older than 5 s.
- **Mode selection**: `MONGODB_URI` set → Mongo mode, **no demo seed**
  (no demo admin/reader/author/books/coupons). Unset → demo mode exactly
  as before (ephemeral JSON + demo seed), labelled in health + UI banner.
- **Honest failure**: URI set but Atlas unreachable → health **503**
  `ok:false, store:"mongodb", atlasConnected:false`, all other `/api`
  routes 503. **Never** silently falls back to ephemeral demo storage.
- **Admin bootstrap**: first registration with `ADMIN_EMAIL` becomes admin,
  only while no admin exists (env var cannot mint admins later).
- **Backup**: admin-only `GET /api/admin/export` — JSON of all collections
  (Atlas free M0 has no automatic backups). Anon 401 / reader 403 tested.
- **Health**: `store: "mongodb" | "json-ephemeral"`, `atlasConnected`
  true only after a real ping, `demoSeed`, `phase: 5`, files warning.
- **UI banner** follows health: demo note / "database connected, files
  temporary until 5B, payment mock" / "database down, nothing saved"
  (AR/FR/EN).
- **Guide**: `docs/ATLAS_SETUP.md` — Waha's step-by-step (free M0, stop if
  card, db user, `0.0.0.0/0` explained + risk, paste URI + ADMIN_EMAIL
  only in Vercel env, success = health `store:"mongodb"`).

## Verification

- **Tests 49/49** (`npm test`): 44 Phase 1–4 regressions + 5 new Phase 5A
  (URI db-name, demo health labels, mongo no-seed + bootstrap +
  persistence-across-restart + export auth, write-failure 500, degraded
  503 no-fallback). One Phase 4 assertion updated: health `phase` 4 → 5.
- **Frontend build pass** (Reader lazy-chunk size warning as before).
- Local smoke: demo mode health/books OK.
- Staging redeployed free (no card): deployment
  `dpl_BM1sxq5Sf9mNosAVqGu14nqdcgqb` READY, production alias
  https://kitabos-staging.vercel.app — live health 200
  `phase:5, store:"json-ephemeral", atlasConnected:false, demoSeed:true`
  (demo mode, `MONGODB_URI` not set yet), home 200, books 200 (4 demo).

## Proven vs NOT proven (honest)

- Proven with a **faithful in-memory fake** of the driver client (same
  surface the adapter calls): adapter logic, mode selection, no-seed,
  bootstrap, write-through + restart persistence shape, export, failure
  modes. **Not** a real Atlas connection — no credentials exist yet.
- **Persistence is live only after Waha** creates the free M0 cluster and
  pastes `MONGODB_URI` + `ADMIN_EMAIL` in Vercel (docs/ATLAS_SETUP.md),
  then redeploy. Final proof to run with him: register → redeploy →
  account/data still there; health `atlasConnected:true`.
- Known limit: two serverless instances writing within the same ~5 s
  reload window can overwrite a collection snapshot (last writer wins).
  Acceptable at launch scale; per-document repository is later hardening.
- **Files do not persist yet**: PDF/covers stay local/ephemeral `/tmp`
  until Phase 5B (Backblaze B2). Metadata persists, files don't.
- Payment/payouts still manual/mock (5C), email mock (5D), demo accounts
  still exist in demo mode only (removed from the real path by no-seed;
  full hardening 5E). Vercel Hobby = staging only (5E host decision).
