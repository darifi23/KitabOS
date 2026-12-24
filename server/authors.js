// Phase 4 authors — onboarding, commission earnings ledger, mock payouts.
//
// Money rules (integer centimes MAD, documented + tested):
// - Platform commission default 15% (settings.commissionPercent), admin may
//   set a per-author override (authorProfiles[].commissionPercent). The rate
//   in force when an order is CONFIRMED is snapshotted into each ledger entry.
// - A coupon discount is allocated across ALL order items proportionally to
//   gross price using the largest-remainder method, so the shares sum to the
//   order discount exactly to the centime. net = gross - discountShare.
// - commission = round-half-up(net * rate / 100); authorEarning = net - commission.
// - Ledger entries are created ONLY when an order becomes paid (admin manual
//   confirmation). Pending/cancelled orders earn nothing. A refund appends
//   negative reversal entries (history is never rewritten). Books owned by
//   the platform/admin earn no author ledger entry (platform keeps the sale).
// - Balance = sum(ledger earnings) - sum(paid mock payouts). Available =
//   balance - sum(requested payouts), clamped at 0 for payout requests, so a
//   payout can never exceed earnings. If a refund lands after a payout, the
//   balance can go negative (amount owed back, offset by future earnings) and
//   new payout requests stay blocked until it recovers.
// - Payouts are MANUAL/MOCK records only: no real money moves, no bank
//   details are collected or stored anywhere.
import { id } from './store.js';

export const DEFAULT_COMMISSION_PERCENT = 15;
export const DEFAULT_PAYOUT_MIN_CENTIMES = 5000; // 50 DH

// Largest-remainder proportional allocation: shares sum EXACTLY to total.
export function allocateDiscount(items, discountCentimes) {
  const subtotal = items.reduce((sum, i) => sum + i.priceCentimes, 0);
  if (!discountCentimes || subtotal <= 0) return items.map(() => 0);
  const exact = items.map((i) => (discountCentimes * i.priceCentimes) / subtotal);
  const shares = exact.map((x) => Math.floor(x));
  let remainder = discountCentimes - shares.reduce((a, b) => a + b, 0);
  const byFraction = exact
    .map((x, idx) => ({ idx, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac || a.idx - b.idx);
  for (const { idx } of byFraction) {
    if (remainder <= 0) break;
    shares[idx] += 1;
    remainder -= 1;
  }
  return shares;
}

export const commissionFor = (netCentimes, percent) =>
  Math.round((netCentimes * percent) / 100); // half-up to the centime

export function effectiveCommissionPercent(db, authorId) {
  const profile = (db.authorProfiles || []).find((p) => p.userId === authorId);
  if (profile && Number.isFinite(profile.commissionPercent)) return profile.commissionPercent;
  const global = db.settings?.commissionPercent;
  return Number.isFinite(global) ? global : DEFAULT_COMMISSION_PERCENT;
}

// Called by commerce when an order transitions to paid. Idempotent.
export function recordOrderEarnings(store, order) {
  const db = store.db;
  if ((db.earningsLedger || []).some((e) => e.orderId === order.id && e.type === 'sale')) return [];
  const shares = allocateDiscount(order.items, order.discountCentimes || 0);
  const created = [];
  order.items.forEach((item, idx) => {
    const book = db.books.find((b) => b.id === item.bookId);
    const authorId = item.authorId || book?.authorId || null;
    const author = authorId ? db.users.find((u) => u.id === authorId) : null;
    if (!author || author.role !== 'author') return; // platform/admin book
    const grossCentimes = item.priceCentimes;
    const discountShareCentimes = shares[idx];
    const netCentimes = grossCentimes - discountShareCentimes;
    const commissionPercent = effectiveCommissionPercent(db, author.id);
    const commissionCentimes = commissionFor(netCentimes, commissionPercent);
    const entry = {
      id: id(), orderId: order.id, orderNumber: order.number, bookId: item.bookId,
      authorId: author.id, type: 'sale',
      grossCentimes, discountShareCentimes, netCentimes,
      commissionPercent, commissionCentimes,
      earningCentimes: netCentimes - commissionCentimes,
      currency: 'MAD', createdAt: new Date().toISOString(),
    };
    db.earningsLedger.push(entry);
    created.push(entry);
  });
  return created;
}

// Called by commerce on refund: appends exact negative reversals. Idempotent.
export function reverseOrderEarnings(store, order) {
  const db = store.db;
  if ((db.earningsLedger || []).some((e) => e.orderId === order.id && e.type === 'refund_reversal')) return [];
  const created = [];
  for (const e of db.earningsLedger.filter((x) => x.orderId === order.id && x.type === 'sale')) {
    const reversal = {
      id: id(), orderId: order.id, orderNumber: order.number, bookId: e.bookId,
      authorId: e.authorId, type: 'refund_reversal',
      grossCentimes: -e.grossCentimes,
      discountShareCentimes: -e.discountShareCentimes,
      netCentimes: -e.netCentimes,
      commissionPercent: e.commissionPercent,
      commissionCentimes: -e.commissionCentimes,
      earningCentimes: -e.earningCentimes,
      currency: 'MAD', createdAt: new Date().toISOString(),
    };
    db.earningsLedger.push(reversal);
    created.push(reversal);
  }
  return created;
}

export function authorTotals(db, authorId) {
  const ledger = (db.earningsLedger || []).filter((e) => e.authorId === authorId);
  const sum = (key) => ledger.reduce((s, e) => s + e[key], 0);
  const payouts = (db.payouts || []).filter((p) => p.authorId === authorId);
  const paidOutCentimes = payouts
    .filter((p) => p.status === 'paid_mock').reduce((s, p) => s + p.amountCentimes, 0);
  const requestedCentimes = payouts
    .filter((p) => p.status === 'requested').reduce((s, p) => s + p.amountCentimes, 0);
  const earningsCentimes = sum('earningCentimes');
  const balanceCentimes = earningsCentimes - paidOutCentimes;
  return {
    grossCentimes: sum('grossCentimes'),
    discountShareCentimes: sum('discountShareCentimes'),
    netCentimes: sum('netCentimes'),
    commissionCentimes: sum('commissionCentimes'),
    earningsCentimes,
    paidOutCentimes,
    requestedCentimes,
    balanceCentimes,
    availableCentimes: Math.max(0, balanceCentimes - requestedCentimes),
    salesCount: ledger.filter((e) => e.type === 'sale').length,
  };
}

export function registerAuthors(app, ctx) {
  const { store, requireAuth, requireAdmin, publicBook } = ctx;
  const db = () => store.db;
  const now = () => new Date().toISOString();
  const payoutMin = () => db().settings?.payoutMinCentimes ?? DEFAULT_PAYOUT_MIN_CENTIMES;

  const requireAuthor = (req, res, next) => {
    if (req.user.role !== 'author') return res.status(403).json({ error: 'author only' });
    next();
  };
  const profileOf = (userId) => (db().authorProfiles || []).find((p) => p.userId === userId) || null;
  const publicProfile = (p) => (p ? { ...p } : null);
  const latestApplication = (userId) => [...(db().authorApplications || [])]
    .filter((a) => a.userId === userId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;

  // --- onboarding ---
  app.get('/api/author/me', requireAuth, (req, res) => {
    res.json({
      isAuthor: req.user.role === 'author',
      profile: publicProfile(profileOf(req.user.id)),
      application: latestApplication(req.user.id),
      commissionPercent: req.user.role === 'author'
        ? effectiveCommissionPercent(db(), req.user.id) : null,
      payoutMinCentimes: payoutMin(),
      payoutsMock: true,
    });
  });

  app.post('/api/author/apply', requireAuth, (req, res) => {
    if (req.user.role === 'admin') return res.status(403).json({ error: 'admins cannot apply as authors' });
    if (req.user.role === 'author') return res.status(409).json({ error: 'you are already an author' });
    const penName = String(req.body?.penName || '').trim();
    const bio = String(req.body?.bio || '').trim();
    const payoutNote = String(req.body?.payoutNote || '').trim();
    if (penName.length < 2 || penName.length > 80) {
      return res.status(400).json({ error: 'penName (2-80 chars) required' });
    }
    if (bio.length > 1000 || payoutNote.length > 300) {
      return res.status(400).json({ error: 'bio/payoutNote too long' });
    }
    // No real bank details are collected in Phase 4 — reject long digit runs.
    if (/\d[\d\s-]{10,}\d/.test(payoutNote)) {
      return res.status(400).json({
        error: 'do not enter bank account numbers here — payout details are arranged later, payouts are mock for now',
      });
    }
    const existing = latestApplication(req.user.id);
    if (existing && existing.status === 'pending') {
      return res.status(409).json({ error: 'an author application is already pending' });
    }
    const application = {
      id: id(), userId: req.user.id, penName, bio, payoutNote,
      status: 'pending', createdAt: now(), decidedAt: null, decidedBy: null, decisionNote: null,
    };
    db().authorApplications.push(application);
    store.save();
    res.status(201).json({ application });
  });

  app.get('/api/admin/author-applications', requireAdmin, (req, res) => {
    let apps = [...(db().authorApplications || [])]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    if (req.query.status) apps = apps.filter((a) => a.status === req.query.status);
    res.json({
      applications: apps.map((a) => {
        const u = db().users.find((x) => x.id === a.userId);
        return { ...a, user: u ? { id: u.id, name: u.name, email: u.email, role: u.role } : null };
      }),
    });
  });

  const decideApplication = (approved) => (req, res) => {
    const application = (db().authorApplications || []).find((a) => a.id === req.params.id);
    if (!application) return res.status(404).json({ error: 'application not found' });
    if (application.status !== 'pending') {
      return res.status(409).json({ error: `application already ${application.status}` });
    }
    const user = db().users.find((u) => u.id === application.userId);
    if (!user) return res.status(404).json({ error: 'applicant not found' });
    application.status = approved ? 'approved' : 'rejected';
    application.decidedAt = now();
    application.decidedBy = req.user.id;
    application.decisionNote = String(req.body?.note || '').trim().slice(0, 500) || null;
    if (approved) {
      user.role = 'author'; // keeps the same account + reader library
      let profile = profileOf(user.id);
      if (!profile) {
        profile = {
          id: id(), userId: user.id, penName: application.penName, bio: application.bio,
          payoutNote: application.payoutNote, commissionPercent: null,
          createdAt: now(), updatedAt: now(),
        };
        db().authorProfiles.push(profile);
      } else {
        profile.penName = application.penName;
        profile.bio = application.bio;
        profile.payoutNote = application.payoutNote;
        profile.updatedAt = now();
      }
    }
    store.save();
    res.json({ application });
  };
  app.post('/api/admin/author-applications/:id/approve', requireAdmin, decideApplication(true));
  app.post('/api/admin/author-applications/:id/reject', requireAdmin, decideApplication(false));

  // --- author dashboard / earnings ---
  app.get('/api/author/dashboard', requireAuth, requireAuthor, (req, res) => {
    const books = db().books
      .filter((b) => b.authorId === req.user.id)
      .map((b) => {
        const entries = (db().earningsLedger || []).filter((e) => e.bookId === b.id && e.authorId === req.user.id);
        return {
          ...publicBook(b, req.user),
          salesCount: entries.filter((e) => e.type === 'sale').length
            - entries.filter((e) => e.type === 'refund_reversal').length,
          earningsCentimes: entries.reduce((s, e) => s + e.earningCentimes, 0),
        };
      });
    res.json({
      profile: publicProfile(profileOf(req.user.id)),
      commissionPercent: effectiveCommissionPercent(db(), req.user.id),
      payoutMinCentimes: payoutMin(),
      payoutsMock: true,
      books,
      totals: authorTotals(db(), req.user.id),
      ledger: [...(db().earningsLedger || [])]
        .filter((e) => e.authorId === req.user.id)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
      payouts: [...(db().payouts || [])]
        .filter((p) => p.authorId === req.user.id)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
    });
  });

  app.patch('/api/author/profile', requireAuth, requireAuthor, (req, res) => {
    const profile = profileOf(req.user.id);
    if (!profile) return res.status(404).json({ error: 'author profile not found' });
    const { penName, bio, payoutNote } = req.body || {};
    if (penName !== undefined) {
      if (String(penName).trim().length < 2 || String(penName).trim().length > 80) {
        return res.status(400).json({ error: 'penName (2-80 chars) required' });
      }
      profile.penName = String(penName).trim();
    }
    if (bio !== undefined) profile.bio = String(bio).trim().slice(0, 1000);
    if (payoutNote !== undefined) {
      if (/\d[\d\s-]{10,}\d/.test(String(payoutNote))) {
        return res.status(400).json({ error: 'do not enter bank account numbers here — payouts are mock for now' });
      }
      profile.payoutNote = String(payoutNote).trim().slice(0, 300);
    }
    profile.updatedAt = now();
    store.save();
    res.json({ profile: publicProfile(profile) });
  });

  // --- mock payouts ---
  app.post('/api/author/payouts/request', requireAuth, requireAuthor, (req, res) => {
    const totals = authorTotals(db(), req.user.id);
    const amount = req.body?.amountCentimes === undefined
      ? totals.availableCentimes : req.body.amountCentimes;
    if (!Number.isInteger(amount) || amount <= 0) {
      return res.status(400).json({ error: 'amountCentimes must be a positive integer' });
    }
    if (amount < payoutMin()) {
      return res.status(400).json({ error: `minimum payout is ${payoutMin()} centimes` });
    }
    if (amount > totals.availableCentimes) {
      return res.status(409).json({
        error: `amount exceeds available balance (${totals.availableCentimes} centimes)`,
      });
    }
    const payout = {
      id: id(), authorId: req.user.id, amountCentimes: amount, currency: 'MAD',
      status: 'requested', mock: true,
      note: String(req.body?.note || '').trim().slice(0, 300) || null,
      createdAt: now(), paidAt: null, paidBy: null, reference: null,
      rejectedAt: null, rejectedBy: null, rejectReason: null,
    };
    db().payouts.push(payout);
    store.save();
    res.status(201).json({ payout, totals: authorTotals(db(), req.user.id) });
  });

  const publicPayout = (p) => {
    const u = db().users.find((x) => x.id === p.authorId);
    const profile = profileOf(p.authorId);
    return {
      ...p,
      author: u ? { id: u.id, name: u.name, email: u.email, penName: profile?.penName || u.name } : null,
    };
  };

  app.get('/api/admin/payouts', requireAdmin, (req, res) => {
    let payouts = [...(db().payouts || [])]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    if (req.query.status) payouts = payouts.filter((p) => p.status === req.query.status);
    res.json({ payouts: payouts.map(publicPayout), mock: true });
  });

  app.post('/api/admin/payouts/:id/pay', requireAdmin, (req, res) => {
    const payout = (db().payouts || []).find((p) => p.id === req.params.id);
    if (!payout) return res.status(404).json({ error: 'payout not found' });
    if (payout.status === 'paid_mock') {
      return res.status(409).json({ error: 'payout already paid (mock) — double-pay blocked' });
    }
    if (payout.status !== 'requested') {
      return res.status(409).json({ error: `cannot pay a ${payout.status} payout` });
    }
    // Re-check balance at pay time (a refund may have landed since request):
    // available excluding this request must still cover it.
    const totals = authorTotals(db(), payout.authorId);
    const availableForThis = totals.balanceCentimes
      - (totals.requestedCentimes - payout.amountCentimes);
    if (payout.amountCentimes > availableForThis) {
      return res.status(409).json({ error: 'author balance no longer covers this payout' });
    }
    payout.status = 'paid_mock';
    payout.paidAt = now();
    payout.paidBy = req.user.id;
    payout.reference = String(req.body?.reference || '').trim().slice(0, 200) || 'MOCK-PAYOUT';
    store.save();
    res.json({ payout: publicPayout(payout) });
  });

  app.post('/api/admin/payouts/:id/reject', requireAdmin, (req, res) => {
    const payout = (db().payouts || []).find((p) => p.id === req.params.id);
    if (!payout) return res.status(404).json({ error: 'payout not found' });
    if (payout.status !== 'requested') {
      return res.status(409).json({ error: `cannot reject a ${payout.status} payout` });
    }
    payout.status = 'rejected';
    payout.rejectedAt = now();
    payout.rejectedBy = req.user.id;
    payout.rejectReason = String(req.body?.reason || '').trim().slice(0, 500) || null;
    store.save();
    res.json({ payout: publicPayout(payout) });
  });

  // --- admin: authors overview + commission settings ---
  app.get('/api/admin/authors', requireAdmin, (req, res) => {
    const authors = db().users
      .filter((u) => u.role === 'author')
      .map((u) => ({
        id: u.id, name: u.name, email: u.email,
        profile: publicProfile(profileOf(u.id)),
        commissionPercent: effectiveCommissionPercent(db(), u.id),
        books: db().books.filter((b) => b.authorId === u.id).length,
        totals: authorTotals(db(), u.id),
      }));
    res.json({
      authors,
      settings: {
        commissionPercent: db().settings?.commissionPercent ?? DEFAULT_COMMISSION_PERCENT,
        payoutMinCentimes: payoutMin(),
      },
    });
  });

  const validPercent = (v) => Number.isFinite(v) && v >= 0 && v <= 90;

  app.put('/api/admin/author-settings', requireAdmin, (req, res) => {
    const { commissionPercent, payoutMinCentimes } = req.body || {};
    if (!db().settings) db().settings = {};
    if (commissionPercent !== undefined) {
      if (!validPercent(commissionPercent)) {
        return res.status(400).json({ error: 'commissionPercent must be 0-90' });
      }
      db().settings.commissionPercent = commissionPercent;
    }
    if (payoutMinCentimes !== undefined) {
      if (!Number.isInteger(payoutMinCentimes) || payoutMinCentimes < 0) {
        return res.status(400).json({ error: 'payoutMinCentimes must be a non-negative integer' });
      }
      db().settings.payoutMinCentimes = payoutMinCentimes;
    }
    store.save();
    res.json({
      settings: {
        commissionPercent: db().settings.commissionPercent,
        payoutMinCentimes: db().settings.payoutMinCentimes,
      },
    });
  });

  app.patch('/api/admin/authors/:userId', requireAdmin, (req, res) => {
    const user = db().users.find((u) => u.id === req.params.userId && u.role === 'author');
    if (!user) return res.status(404).json({ error: 'author not found' });
    const profile = profileOf(user.id);
    if (!profile) return res.status(404).json({ error: 'author profile not found' });
    const { commissionPercent } = req.body || {};
    if (commissionPercent !== null && !validPercent(commissionPercent)) {
      return res.status(400).json({ error: 'commissionPercent must be 0-90 or null (global default)' });
    }
    profile.commissionPercent = commissionPercent;
    profile.updatedAt = now();
    store.save();
    res.json({ profile: publicProfile(profile), effectiveCommissionPercent: effectiveCommissionPercent(db(), user.id) });
  });
}
