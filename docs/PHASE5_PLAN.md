# KitabOS — Phase 5 Plan (Launch Readiness)

Date: 2026-12-24. Status: **PLAN ONLY** — no code, no signups, no deploy, no push, no spending yet.
Waha approves the decisions in §8, then we build sub-phase by sub-phase, gate by gate.
Rules stay: free-first, **no payment card — if any service asks for a card, we stop and tell Waha**.
Secrets are entered by Waha himself in the service/host settings, never in chat, never in code.

Current state (from README + Phase 4 gate): Phases 1–4 done, tests 44/44, public repo
`darifi23/KitabOS`, staging https://kitabos-staging.vercel.app (Vercel Hobby free).
Staging data is demo data in ephemeral `/tmp` JSON — it can reset at any time.
Payment + author payouts are manual/mock. Demo accounts are public test-only.
Atlas, email and file storage are **not connected**. Waha's real-phone verdict is still pending.

## 1. Goal of Phase 5

**One sentence:** make KitabOS safe to take its first real orders — real data that does not
disappear, real book files stored privately, a real way to get paid in dirhams, real emails,
and no demo accounts left open.

"Launch-ready" **means**: a small number of real readers/authors can register, pay, read,
and get support, with backups and a rollback plan.
It does **not** mean: big scale, perfect piracy protection, a native app, EPUB, or legal/tax
advice. Those stay later (see §9).

## 2. Order of work

5A Database → 5B File storage → 5C Real payment → 5D Email + password reset → 5E Launch hardening.
Each sub-phase: build locally, run tests, redeploy free staging, Waha phone-checks, then next.
Nothing goes to real customers before the 5E gate.

---

## 3. Phase 5A — Persistent database

**Why:** today all data is a JSON file. On staging it lives in `/tmp` and resets. Real orders,
library access and author earnings must never disappear.

| Option | Free offer (checked 2026-12-24) | Card? | Fit |
|---|---|---|---|
| **MongoDB Atlas Free (M0)** | 512 MB storage, 100 ops/sec, 500 connections, 10 GB in + 10 GB out per 7 days, never expires; pauses after 30 days with zero connections; **no automatic backups on free** [1][2] | No | **Best fit.** Waha already has an Atlas account/cluster, and KitabOS is MERN — data shapes already mirror Mongoose models. |
| Neon Postgres Free | 1 GB/project, 100 CU-hours/month, 5 GB egress, permanent, scale-to-zero [3] | No | Good database, but KitabOS is built for MongoDB; switching means rewriting the data layer to SQL. Only if we abandon MERN. |
| Stay on JSON file | 0 DH | No | **Rejected.** Resets on staging, no concurrent-write safety, no backup story. Fine for demo, not for real money. |

**Plan:** Mongoose models for users, categories, books, orders, entitlements, progress,
coupons, ledger, payouts, settings. Keep money as integer centimes. A one-time migration
script imports the local JSON (demo data only if Waha wants it; default: start clean with
real admin + his real books). Daily backup: scheduled export (`mongodump`-style JSON export)
to file storage, because Atlas free has no backups [1]. Keep the JSON store behind a flag
for local tests so the 44 tests keep running offline.

- **Waha does:** log in to Atlas, create a **new project + free M0 cluster** for KitabOS
  (separate from other projects so limits don't mix), create a database user, allow network
  access, and paste the connection string into Vercel env settings himself.
- **Muse does:** models, migration script, backup export, tests, staging redeploy, gate report.
- **Gate:** tests pass (44 + new DB tests), staging survives a redeploy with data intact,
  backup file exists and a restore is tested locally.
- **Honest limits:** 512 MB is years of orders/users (books' PDFs are files, not database),
  but free Atlas is shared/slow and pauses after 30 idle days — a live store won't be idle.
  Paid step later: Atlas Flex from ~$8/month [2] — only with Waha's approval and a card decision.

## 4. Phase 5B — Persistent file storage (PDFs + covers)

**Why:** book PDFs are the product. They must be **private** (only entitled readers), survive
redeploys, and load fast on phones. Today they sit in ephemeral `/tmp`.

| Option | Free offer (checked 2026-12-24) | Card? | Private files? |
|---|---|---|---|
| **Backblaze B2** | First **10 GB always free**, egress free up to 3× stored data, then $0.01/GB; S3-compatible API, presigned URLs [4][5] | **No** | Yes — private buckets + short-lived presigned links. (Public buckets need payment history [5], so covers are served through our API instead.) |
| Cloudinary Free | 25 monthly credits shared: 1 credit = 1 GB storage **or** 1 GB bandwidth **or** 1,000 transforms [6][7] | No | Authenticated delivery exists, but expiry/token rules are fiddly [8]; great for cover images, awkward for paid PDFs. |
| Supabase Storage Free | 1 GB files, 50 MB/file, 5 GB egress; **project pauses after 1 week idle** [9][10] | Not confirmed | Yes, private buckets + signed URLs. 1 GB is small (~100–200 books) and pausing is bad for a store. |
| Cloudflare R2 | 10 GB free, free egress [11] | **Yes — payment method required to activate, even for free tier** [11][12] | Yes, but card rule = **excluded by Waha's no-card rule** unless he changes it. |
| Vercel Blob Hobby | 1 GB storage, 10 GB transfer/month, hard block for 30 days if exceeded [13] | No (already on Vercel) | Private delivery exists, but 1 GB is small and the 30-day block would close the reader. |

**Plan (recommended): Backblaze B2 private bucket.** Upload flow stays server-side with the
same validation (magic bytes, 20 MB PDF / 2 MB cover, rights tick). Reading flow: server checks
entitlement, then gives the reader a **short-lived presigned URL**; enable **HTTP range
requests** so PDF.js loads page-by-page instead of downloading the whole book (faster on
phones, less bandwidth). Covers: small files served through the API with cache headers.
Preview stays a truncated PDF, generated server-side, never the full file.

- **Waha does:** create Backblaze account (email only), create private bucket + application
  key, paste key ID/secret into Vercel env settings himself. Stop and tell Muse if a card is asked.
- **Muse does:** storage adapter, upload/read/preview changes, range support, tests, gate report.
- **Gate:** upload a real book on staging, redeploy, book still there; anonymous 401,
  non-entitled 403, entitled reader opens fast on Waha's phone; presigned link expires.
- **Honest limits:** free egress = 3× what we store — with 1 GB of books that's ~3 GB/month
  of reading (≈600 reads of a 5 MB book). Enough to start; if reading grows, egress is
  $0.01/GB (needs card) or we move covers/reader traffic to Cloudinary credits. Screenshots
  can never be fully prevented — stated in the reader already.

## 5. Phase 5C — Real payment in MAD

**Big change found in research:** **CMI no longer signs new merchants** (since 1 Nov 2024,
Competition Council decision). You now sign with a Bank Al-Maghrib-licensed acquirer
(Payzone/Vantage, Naps, CdM Pay, Attijari Payment, M2T…) or an aggregator like YouCan Pay;
CMI only processes in the background [14][15]. Stripe is not available to Moroccan companies [14].
Interchange on Moroccan cards is capped at 0.50% since 1 Oct 2026, but your total commission
is negotiated and usually not published [15][16].

| Option | Cost (sources, Dec 2026) | Requirements | Notes |
|---|---|---|---|
| **Manual bank transfer (keep, real version)** | 0 DH fees | Waha's real bank details in payment instructions; admin confirms each payment | Already built (Phase 3). Slow (buyer waits for confirmation) but works day one, no contract. **Launch fallback.** |
| **YouCan Pay** | **3.9% + 2 MAD** per Moroccan-card payment, 4.9% + 2 MAD international; no setup/monthly fee; **30% held ~30 days** as reserve; caps 5,000 MAD/day, 35,000 MAD/week at start; withdraw to bank (>500 DH, 4–10 business days) or CashPlus [17][18][19] | Adult living in Morocco, CIN identity check, Moroccan bank account or CashPlus; **individuals OK, no company needed** [18][19] | Waha already has YouCan (Enigma Crest). Fastest real card option. Fees are the highest, and the 30% reserve hurts cash flow. API/webhook integration into our own site: docs exist but must be verified in a spike — **UNVERIFIED** until tested. Whether digital goods/ebooks are accepted: **ask YouCan Pay, UNVERIFIED**. |
| Payzone (Vantage Payment Systems) | Reported ~1.8% Moroccan cards / 3% foreign, setup reported from 800 MAD (elloha partner page, updated 2026-12-23) to 1,000–5,000 MAD elsewhere; security deposit taken from first sales [20][21] | Merchant contract, legal documents (company or auto-entrepreneur per some sources — conflicting), RIB, site with legal pages; ~1–3 weeks [20][21] | Cheaper per sale than YouCan Pay, real gateway with hosted page + notifications. Exact fees are negotiated — **get a written quote**. Auto-entrepreneur acceptance: **UNVERIFIED, ask them**. |
| Naps / bank acquirers (CdM Pay, Attijari Payment…) | Naps publishes 1.68% HT Moroccan cards, 3% international, **6,900 MAD HT setup**, 2,900 MAD/year (first year free) [15] | Company or auto-entrepreneur (Naps); RC/patente/RIB/ID dossier; site compliance check [15][16] | Setup fee is real money before first sale — later, when volume justifies it. |
| PayPal | Merchant rate for Morocco 4.40% + fixed fee [22]; MAD presentment exists in PayPal developer docs [23], but YouCan's checkout said PayPal unsupported for MAD | PayPal business account; withdrawal to Moroccan bank has special rules/fees [24] | Conflicting signals — **UNVERIFIED for MAD checkout**. Not a launch path; maybe later for foreign buyers in EUR/USD. |

**Plan:** launch with **manual bank transfer (real instructions)** + apply for **YouCan Pay**
in parallel as the first automatic card option. Integration design (works for any provider):
checkout creates pending order → redirect to provider hosted page → **webhook/callback verified
server-side** (signature + amount + order id) → only then order = paid, entitlement granted,
ledger posted (same idempotent confirm path as Phase 3/4). Refund: provider refund or manual
refund both revoke entitlement and append ledger reversals. Never grant access from the
browser return page alone. Test mode first, then one real small payment by Waha himself.

- **Waha does:** decide legal status path (individual now vs auto-entrepreneur/company later),
  open YouCan Pay (CIN + RIB are his to enter), ask them the two UNVERIFIED questions
  (digital goods? API/webhook for own website?), paste API keys into Vercel env himself.
- **Muse does:** provider spike against test mode, webhook handler + tests (duplicate webhook,
  wrong amount, refund), checkout UI wording AR/FR/EN, gate report with a real 1-book test sale.
- **Gate:** test-mode payment unlocks a book; webhook replay does not double-grant; refund
  revokes; one real payment by Waha lands and is withdrawable; fees shown honestly in admin.
- **Honest limits:** card fees eat small baskets (2 MAD fixed on a 39 DH book ≈ 5% extra).
  The 30% YouCan Pay reserve means author payouts must wait for cleared funds — payout rules
  in 5E must match. Chargebacks are possible; entitlement revocation on chargeback is required.

## 6. Phase 5D — Email + password reset

**Why:** today email is a mock outbox. Real buyers need order confirmation, "your book is
unlocked", and password reset — without it, support is manual and accounts get lost.

| Option | Free offer (checked 2026-12-24) | Card? | Catch |
|---|---|---|---|
| **Brevo Free** | 300 emails/day (~9,000/month), transactional API/SMTP [25][26] | No | Account approval before sending; "Sent with Brevo" branding on free emails [25]. |
| Resend Free | 3,000/month, 100/day cap, 3 domains [25][26] | No | **Needs a verified domain** to send to anyone [26] — no domain yet = can't launch on it. Cleanest later. |
| Gmail app password | ~500 recipients/day [27] | No | Personal mailbox, no bounce handling, Google discourages app use; fine as emergency fallback only, not the store's voice. |

**Plan:** Brevo free first (sender = a dedicated KitabOS Gmail address Waha creates, verified
in Brevo). Emails: welcome, order pending + payment instructions, payment confirmed/book
unlocked, refund, author application result, payout recorded, password reset (signed token,
1-hour expiry, single use). All AR/FR/EN. When Waha buys a domain, add SPF/DKIM/DMARC and
switch to Resend (or keep Brevo with domain) for deliverability.

- **Waha does:** create Brevo account + KitabOS sender mailbox, verify sender, paste API key
  into Vercel env himself.
- **Muse does:** email templates, reset flow, outbox → real sending with failure logging, tests.
- **Gate:** reset email arrives on Waha's phone, link works once and expires; order emails
  arrive; mock outbox labels removed only for truly-sent mail.
- **Honest limits:** free sending from a Gmail address can land in spam; a domain fixes most
  of it later. 300/day is plenty for launch.

## 7. Phase 5E — Launch hardening

Scope checklist (all must pass before real customers):

1. **Demo removal:** demo admin/reader/author accounts and seeded books/orders deleted or
   disabled in production; real admin created by Waha with a strong password; seed only runs
   in demo mode. Public demo passwords in README stay labelled test-only.
2. **Hosting legality — important:** Vercel **Hobby is personal/non-commercial only**;
   selling on it breaks Vercel's terms (Pro is $20/month) [28][29]. Decision needed (§8):
   keep Hobby for staging only and move production to a free commercial-allowed host
   (to verify, e.g. Cloudflare Pages/Workers free — **UNVERIFIED** for this app shape),
   or accept Vercel Pro cost later. Do not quietly sell on Hobby.
3. **Security review:** session cookie flags, rate limits (login, reset, checkout), upload
   validation re-check, entitlement checks on every file route, webhook signature, secrets
   only in env, dependency audit, error pages that leak nothing, admin action log.
4. **Legal pages (placeholders for Waha/legal review — Muse drafts, Waha approves):**
   terms of sale (CGV), refund policy (note: Moroccan e-commerce expects clear withdrawal/
   refund terms — acquirers check the site for legal pages, prices in DH, HTTPS [14][16]),
   privacy policy, author agreement (rights, 15% commission, payout timing incl. reserve,
   takedown), contact page. **CNDP** (Moroccan data-protection) declaration note: collecting
   names/emails/orders likely needs a CNDP filing — **UNVERIFIED, Waha to confirm** with a
   professional. Tax/invoice: how sales are declared depends on his status (individual vs
   auto-entrepreneur) — accountant question, not Muse's call.
5. **Name/domain:** KitabOS final? Domain (.ma/.com) is the first real cost — only when Waha
   says so; also unlocks Resend email + trust. Trademark check is his/legal step.
6. **Phone gate:** Waha completes the full journey on his real phone: register → buy (manual
   + card if live) → read → reset password → author dashboard. Screenshot + verdict.
7. **Rollback plan:** previous deployment kept one click away on Vercel; database backup
   before launch; if payment breaks, fall back to manual confirmation (already built);
   kill-switch setting to pause checkout without closing the reader/library.
8. **Support basics:** contact email/WhatsApp on site, takedown email for rights complaints,
   admin runbook (confirm payment, refund, payout) in simple steps.

- **Waha does:** real admin password, legal/status decisions, domain decision, phone gate.
- **Muse does:** hardening code + checklists + draft legal pages + runbook, gate report.
- **Gate:** checklist signed off item by item; no demo logins work in production; backup +
  rollback tested; Waha phone verdict = OK.

## 8. Recommendation + decisions for Waha

**Recommended path (free-first, no card):**
Atlas M0 (existing account) + Backblaze B2 private storage + manual bank transfer at launch
with YouCan Pay application in parallel + Brevo email + 5E hardening, production host decided
in 5E (Hobby = staging only). **Monthly cost at launch: 0 DH** in subscriptions.
Money out only as % fees on card sales (YouCan Pay 3.9% + 2 MAD) — no sale, no fee.

**Costs that appear later, and when:** domain (~yearly, when Waha chooses) → email on own
domain; Vercel Pro $20/month **or** host move when selling seriously; Atlas Flex ~$8/month
past 512 MB/speed needs; B2 egress $0.01/GB past free allowance; Payzone/Naps setup
(800–6,900 MAD reported) when card volume makes 3.9% hurt; accountant/legal when status changes.

**Decisions — approve defaults in one tap, or change any line:**

1. Database: **Atlas M0 new project/cluster** (default) — or Neon?
2. Storage: **Backblaze B2 private** (default) — or Cloudinary?
3. Payment launch: **manual transfer + apply YouCan Pay** (default) — or wait for Payzone quote first?
4. Email: **Brevo free** (default) — or buy domain now + Resend?
5. Production host: **decide in 5E, Hobby stays staging-only** (default) — or plan Vercel Pro?
6. Name: **keep KitabOS, domain later** (default) — or rename before launch?
7. First real catalogue: **Waha's own books first, authors after first sales** (default) — or open authors at launch?
8. Author payout timing: **pay only from cleared funds (after reserve)** (default) — must match provider reality.

## 9. Out of scope / not promised

- No real customers before the 5E gate passes. No EPUB, audiobooks, native app, DRM perfection
  (screenshots always possible), multi-store author domains, subscriptions — later phases.
- No invented fees or legal/tax advice: provider terms and Moroccan rules must be confirmed
  with the provider/professional; UNVERIFIED items above stay open until checked.
- Free tiers can change; limits above are as checked 2026-12-24 and re-verified at each gate.
  Stop-if-card rule applies at every signup.

## Sources (accessed 2026-12-24)

[1] Atlas free limits/no backups: https://fastero.com/blog/mongodb-atlas-free-tier
[2] Atlas M0 512 MB, no card, Flex pricing: https://startupscredits.com/guides/mongodb-atlas-free-tier/
[3] Neon Free plan: https://neon.com/pricing
[4] Backblaze B2 free 10 GB, egress 3×: https://www.stork.ai/en/backblaze-b2
[5] B2 no-card signup, public-bucket rule: https://stacksfree.com/blog/backblaze-b2-free-tier-guide-2026/
[6] Cloudinary 25 credits: https://freetier.wiki/services/cloudinary/
[7] Cloudinary free checked on pricing page: https://apisforpeople.com/entries/cloudinary-api/
[8] Cloudinary private vs authenticated delivery: https://transloadit.com/devtips/choosing-the-best-image-cdn-for-your-web-projects/
[9] Supabase Storage free limits: https://wowsql.com/blog/supabase-storage-limits
[10] Supabase pause after 1 week: https://freetier.wiki/services/supabase-storage/
[11] R2 free tier + payment method required: https://cityuderek.com/fa-docs/cloudflare/cloudflare-r2-free-tier-vs-s3
[12] R2 activation needs payment method: https://www.devage.dev/guides/free-file-storage-cloudflare-r2-vs-backblaze-b2-vs-aws-s3
[13] Vercel Blob Hobby limits: https://freetier.wiki/services/vercel-blob/
[14] CMI no longer signs merchants; acquirers/aggregators: https://dinaweb.ma/paiement-en-ligne-maroc/
[15] CMI via acquirer, Naps published fees, dossier: https://vctrum.com/en/cmi-online-payment-morocco
[16] Acquirer dossier, auto-entrepreneur unclear: https://rouguitech.com/blog/paiement-en-ligne-maroc-cmi
[17] YouCan Pay fees/reserve/caps: https://bilapro.com/how-does-youcan-shop-handle-payments-and-transactions/
[18] YouCan Pay withdrawal rules: https://paydaba.ma/fr/blog/youcan-pay-frais-retenue-retrait-quand-recevoir-argent
[19] YouCan Pay individuals, Morocco-only: https://paymap.africa/en/providers/youcan-pay
[20] Payzone fees/documents (Shopify context): https://www.hamza-sehouli.com/blog/methodes-paiement-shopify-maroc
[21] Payzone setup 800 MAD, deposit, 48h settlement (elloha, updated 2026-12-23): https://support.elloha.com/en/articles/11017473-collect-your-money-with-payzone
[22] PayPal merchant fees Morocco 4.40%: https://www.paypalobjects.com/marketing/ua/OA/merchant-fees/en-ROW-102826.pdf
[23] PayPal MAD presentment currency: https://developer.paypal.com/limited-release/presentment-currency/reference/presentment-currency-codes
[24] PayPal Morocco withdrawal rules: https://charipay.ma/en/blog/paypal-au-maroc
[25] Resend vs Brevo free tiers: https://freevpslab.com/posts/free-email-sending-tiers-2026/
[26] Resend domain requirement: https://formsmtp.com/free-smtp-servers
[27] Gmail ~500/day app-password limits: https://tomba.io/blog/gmail-smtp-setup
[28] Vercel Hobby non-commercial, Pro $20: https://leanopstech.com/blog/vercel-hobby-vs-pro/
[29] Vercel terms §4 Hobby restriction: https://vectaloria.com/en/guides/vercel-hobby-vs-pro-pricing/
