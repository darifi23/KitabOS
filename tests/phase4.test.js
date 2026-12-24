import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { DEMO_ADMIN, DEMO_READER, DEMO_AUTHOR } from '../server/seed.js';
import { allocateDiscount, commissionFor } from '../server/authors.js';
import { makeSamplePdf } from '../server/pdf.js';

let server; let base; let dataDir;
let adminCookie; let readerCookie; let authorCookie;
let applicantCookie; let applicantId;
let books; let habit; let marketing; let maths; let maze;
let newBook; let buyerCookie; let saleOrderId;

const req = async (p, { method = 'GET', body, cookie, form } = {}) => {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: {
      ...(form ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch { /* pdf */ }
  return { status: res.status, json, buf, cookie: res.headers.get('set-cookie')?.split(';')[0] };
};
const dashboard = async (cookie = authorCookie) =>
  (await req('/api/author/dashboard', { cookie })).json;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitabos-p4-test-'));
  const app = await createApp({ dataDir });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  adminCookie = (await req('/api/auth/login', { method: 'POST', body: DEMO_ADMIN })).cookie;
  readerCookie = (await req('/api/auth/login', { method: 'POST', body: DEMO_READER })).cookie;
  authorCookie = (await req('/api/auth/login', { method: 'POST', body: DEMO_AUTHOR })).cookie;
  books = (await req('/api/books')).json.books;
  [habit, marketing, maths, maze] = books;
});
after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('seed: demo author owns 2 books, paid order earnings + mock payout, balance 5880', async () => {
  const me = await req('/api/author/me', { cookie: authorCookie });
  assert.equal(me.json.isAuthor, true);
  assert.equal(me.json.commissionPercent, 15);
  assert.equal(me.json.payoutMinCentimes, 5000);
  const dash = await dashboard();
  assert.equal(dash.books.length, 2);
  assert.deepEqual(dash.books.map((b) => b.id).sort(), [habit.id, marketing.id].sort());
  // habit 4900 + marketing 7900 = 12800 gross; 15% = 735 + 1185 = 1920.
  assert.equal(dash.totals.grossCentimes, 12800);
  assert.equal(dash.totals.commissionCentimes, 1920);
  assert.equal(dash.totals.earningsCentimes, 10880);
  assert.equal(dash.totals.paidOutCentimes, 5000);
  assert.equal(dash.totals.balanceCentimes, 5880);
  assert.equal(dash.totals.availableCentimes, 5880);
  assert.equal(dash.ledger.length, 2);
  assert.equal(dash.payouts.length, 1);
  assert.equal(dash.payouts[0].status, 'paid_mock');
  assert.equal(dash.payouts[0].mock, true);
  // Demo reader + pending order untouched by Phase 4 seed.
  assert.equal((await req('/api/library', { cookie: readerCookie })).json.items.length, 2);
  const orders = (await req('/api/orders', { cookie: readerCookie })).json.orders;
  assert.equal(orders.length, 1);
  assert.equal(orders[0].status, 'pending_payment');
});

test('onboarding: reader applies, duplicate blocked, admin approves, library kept', async () => {
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: { name: 'Applicant', email: 'applicant@test.local', password: 'Password123' },
  });
  applicantCookie = reg.cookie; applicantId = reg.json.user.id;
  assert.equal((await req('/api/author/dashboard', { cookie: applicantCookie })).status, 403);

  const applied = await req('/api/author/apply', {
    method: 'POST', cookie: applicantCookie,
    body: { penName: 'Applicant Pen', bio: 'Writes guides.', payoutNote: 'Mock for now' },
  });
  assert.equal(applied.status, 201);
  assert.equal(applied.json.application.status, 'pending');
  assert.equal((await req('/api/author/apply', {
    method: 'POST', cookie: applicantCookie, body: { penName: 'Again' },
  })).status, 409);
  // Applicant cannot approve themselves.
  assert.equal((await req(`/api/admin/author-applications/${applied.json.application.id}/approve`, {
    method: 'POST', cookie: applicantCookie, body: {},
  })).status, 403);

  const approved = await req(`/api/admin/author-applications/${applied.json.application.id}/approve`, {
    method: 'POST', cookie: adminCookie, body: {},
  });
  assert.equal(approved.status, 200);
  const me = await req('/api/author/me', { cookie: applicantCookie });
  assert.equal(me.json.isAuthor, true);
  assert.equal(me.json.profile.penName, 'Applicant Pen');
  assert.equal((await req('/api/auth/me', { cookie: applicantCookie })).json.user.role, 'author');
  assert.equal((await req('/api/library', { cookie: applicantCookie })).status, 200);
  assert.equal((await req('/api/author/apply', {
    method: 'POST', cookie: applicantCookie, body: { penName: 'Again' },
  })).status, 409); // already author
});

test('onboarding guards: bank details rejected, reject flow, admin cannot apply', async () => {
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: { name: 'Second', email: 'second@test.local', password: 'Password123' },
  });
  const cookie = reg.cookie;
  assert.equal((await req('/api/author/apply', {
    method: 'POST', cookie,
    body: { penName: 'Second Pen', payoutNote: 'RIB 123456789012345678901234' },
  })).status, 400); // no bank details collected
  const applied = await req('/api/author/apply', {
    method: 'POST', cookie, body: { penName: 'Second Pen' },
  });
  assert.equal(applied.status, 201);
  const rejected = await req(`/api/admin/author-applications/${applied.json.application.id}/reject`, {
    method: 'POST', cookie: adminCookie, body: { note: 'not yet' },
  });
  assert.equal(rejected.json.application.status, 'rejected');
  assert.equal((await req('/api/author/me', { cookie })).json.isAuthor, false);
  // Re-apply after rejection is allowed.
  assert.equal((await req('/api/author/apply', {
    method: 'POST', cookie, body: { penName: 'Second Pen v2' },
  })).status, 201);
  assert.equal((await req('/api/author/apply', {
    method: 'POST', cookie: adminCookie, body: { penName: 'Admin' },
  })).status, 403);
  assert.equal((await req('/api/author/apply', {
    method: 'POST', body: { penName: 'Anon' },
  })).status, 401);
});

test('isolation: author sees only own books/earnings, cannot touch others or confirm orders', async () => {
  const dash = await dashboard(applicantCookie);
  assert.equal(dash.books.length, 0);
  assert.equal(dash.ledger.length, 0);
  assert.equal(dash.totals.earningsCentimes, 0);
  assert.equal((await req(`/api/author/books/${habit.id}`, {
    method: 'PATCH', cookie: applicantCookie, body: { priceCentimes: 1 },
  })).status, 404);
  assert.equal((await req(`/api/author/books/${habit.id}/submit`, {
    method: 'POST', cookie: applicantCookie, body: {},
  })).status, 404);
  assert.equal((await req('/api/admin/orders/demo-order-pending/confirm', {
    method: 'POST', cookie: authorCookie, body: {},
  })).status, 403); // author cannot confirm orders (incl. own sales)
  assert.equal((await req('/api/admin/authors', { cookie: authorCookie })).status, 403);
  assert.equal((await req('/api/author/dashboard', { cookie: readerCookie })).status, 403);
  // Author keeps reader powers: library + cart for other authors' books.
  assert.equal((await req('/api/cart/items', {
    method: 'POST', cookie: applicantCookie, body: { bookId: maze.id },
  })).status, 201);
});

test('author book: upload draft, submit for review, author cannot publish, admin publishes', async () => {
  const cats = (await req('/api/categories')).json.categories;
  const pdfBytes = await makeSamplePdf('Author Book', 'Demo Author', 6);
  const fd = new FormData();
  fd.append('titleAr', 'كتاب المؤلف'); fd.append('titleEn', 'Author Book');
  fd.append('descriptionAr', 'وصف'); fd.append('categoryId', cats[0].id);
  fd.append('priceCentimes', '10000'); fd.append('language', 'ar');
  fd.append('status', 'published'); // must be ignored: authors create drafts
  fd.append('rightsConfirmed', 'true');
  fd.append('pdf', new Blob([pdfBytes], { type: 'application/pdf' }), 'author.pdf');
  const created = await req('/api/author/books', { method: 'POST', cookie: authorCookie, form: fd });
  assert.equal(created.status, 201);
  newBook = created.json.book;
  assert.equal(newBook.status, 'draft');
  assert.equal(newBook.authorName, 'Demo Author');
  assert.equal((await req('/api/books?q=Author%20Book')).json.books.length, 0);

  assert.equal((await req(`/api/author/books/${newBook.id}`, {
    method: 'PATCH', cookie: authorCookie, body: { status: 'published' },
  })).status, 403); // admin publishes
  const submitted = await req(`/api/author/books/${newBook.id}/submit`, {
    method: 'POST', cookie: authorCookie, body: {},
  });
  assert.equal(submitted.json.book.reviewState, 'in_review');
  const published = await req(`/api/admin/books/${newBook.id}`, {
    method: 'PATCH', cookie: adminCookie, body: { status: 'published' },
  });
  assert.equal(published.json.book.status, 'published');
  assert.equal(published.json.book.reviewState, 'approved');
  assert.equal((await req('/api/books?q=Author%20Book')).json.books.length, 1);
  // Author cannot buy their own book.
  assert.equal((await req('/api/cart/items', {
    method: 'POST', cookie: authorCookie, body: { bookId: newBook.id },
  })).status, 409);
});

test('money math units: proportional allocation sums exactly, commission half-up', () => {
  const items = [{ priceCentimes: 3333 }, { priceCentimes: 3335 }, { priceCentimes: 1 }];
  const shares = allocateDiscount(items, 667);
  assert.equal(shares.reduce((a, b) => a + b, 0), 667);
  assert.deepEqual(allocateDiscount(items, 0), [0, 0, 0]);
  assert.deepEqual(
    allocateDiscount([{ priceCentimes: 10000 }, { priceCentimes: 4900 }], 1490),
    [1000, 490],
  );
  assert.equal(commissionFor(4410, 15), 662); // 661.5 -> 662 half-up
  assert.equal(commissionFor(9000, 15), 1350);
  assert.equal(commissionFor(0, 15), 0);
});

test('sale with coupon: pending earns 0, confirm posts ledger reconciled to centime', async () => {
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: { name: 'Buyer4', email: 'buyer4@test.local', password: 'Password123' },
  });
  buyerCookie = reg.cookie;
  await req('/api/cart/items', { method: 'POST', cookie: buyerCookie, body: { bookId: newBook.id } });
  await req('/api/cart/items', { method: 'POST', cookie: buyerCookie, body: { bookId: habit.id } });
  const placed = await req('/api/orders', {
    method: 'POST', cookie: buyerCookie, body: { couponCode: 'WELCOME10' },
  });
  assert.equal(placed.status, 201);
  saleOrderId = placed.json.order.id;
  // 10000 + 4900 = 14900; -10% 1490; total 13410.
  assert.equal(placed.json.order.subtotalCentimes, 14900);
  assert.equal(placed.json.order.discountCentimes, 1490);
  assert.equal(placed.json.order.totalCentimes, 13410);
  assert.ok(placed.json.order.items.every((i) => i.authorId === 'demo-author'));

  let dash = await dashboard();
  assert.equal(dash.totals.earningsCentimes, 10880); // pending earns nothing

  const confirmed = await req(`/api/admin/orders/${saleOrderId}/confirm`, {
    method: 'POST', cookie: adminCookie, body: {},
  });
  assert.equal(confirmed.json.order.status, 'paid');
  dash = await dashboard();
  const entries = dash.ledger.filter((e) => e.orderId === saleOrderId && e.type === 'sale');
  assert.equal(entries.length, 2);
  const byBook = Object.fromEntries(entries.map((e) => [e.bookId, e]));
  // newBook: gross 10000, share 1000, net 9000, commission 1350, earning 7650.
  assert.deepEqual(
    [byBook[newBook.id].grossCentimes, byBook[newBook.id].discountShareCentimes,
      byBook[newBook.id].netCentimes, byBook[newBook.id].commissionCentimes,
      byBook[newBook.id].earningCentimes],
    [10000, 1000, 9000, 1350, 7650],
  );
  // habit: gross 4900, share 490, net 4410, commission 662, earning 3748.
  assert.deepEqual(
    [byBook[habit.id].grossCentimes, byBook[habit.id].discountShareCentimes,
      byBook[habit.id].netCentimes, byBook[habit.id].commissionCentimes,
      byBook[habit.id].earningCentimes],
    [4900, 490, 4410, 662, 3748],
  );
  assert.equal(entries.reduce((s, e) => s + e.discountShareCentimes, 0), 1490);
  assert.equal(entries.reduce((s, e) => s + e.netCentimes, 0), 13410); // = order total
  assert.equal(dash.totals.earningsCentimes, 10880 + 7650 + 3748);
  // Double-confirm does not double-post earnings.
  await req(`/api/admin/orders/${saleOrderId}/confirm`, { method: 'POST', cookie: adminCookie, body: {} });
  dash = await dashboard();
  assert.equal(dash.ledger.filter((e) => e.orderId === saleOrderId).length, 2);
  assert.equal(dash.totals.earningsCentimes, 22278);
});

test('refund appends negative reversals, earnings and access removed', async () => {
  const refunded = await req(`/api/admin/orders/${saleOrderId}/refund`, {
    method: 'POST', cookie: adminCookie, body: { reason: 'test refund' },
  });
  assert.equal(refunded.json.order.status, 'refunded');
  const dash = await dashboard();
  const reversals = dash.ledger.filter((e) => e.orderId === saleOrderId && e.type === 'refund_reversal');
  assert.equal(reversals.length, 2);
  assert.equal(reversals.reduce((s, e) => s + e.earningCentimes, 0), -(7650 + 3748));
  assert.equal(dash.totals.earningsCentimes, 10880); // back to seed
  assert.equal(dash.totals.balanceCentimes, 5880);
  assert.equal((await req(`/api/books/${newBook.id}/file`, { cookie: buyerCookie })).status, 403);
  // Idempotent refund: no second reversal.
  await req(`/api/admin/orders/${saleOrderId}/refund`, { method: 'POST', cookie: adminCookie, body: {} });
  assert.equal((await dashboard()).ledger.filter((e) => e.orderId === saleOrderId).length, 4);
});

test('payouts: min/available guards, request reserves, admin pays mock, double-pay blocked', async () => {
  assert.equal((await req('/api/author/payouts/request', {
    method: 'POST', cookie: authorCookie, body: { amountCentimes: 4999 },
  })).status, 400); // below 5000 minimum
  assert.equal((await req('/api/author/payouts/request', {
    method: 'POST', cookie: authorCookie, body: { amountCentimes: 5881 },
  })).status, 409); // above available 5880
  const requested = await req('/api/author/payouts/request', {
    method: 'POST', cookie: authorCookie, body: { amountCentimes: 5000 },
  });
  assert.equal(requested.status, 201);
  assert.equal(requested.json.payout.status, 'requested');
  assert.equal(requested.json.payout.mock, true);
  assert.equal(requested.json.totals.availableCentimes, 880);
  // Reserved: cannot request the same money twice.
  assert.equal((await req('/api/author/payouts/request', {
    method: 'POST', cookie: authorCookie, body: { amountCentimes: 5000 },
  })).status, 409);
  const payoutId = requested.json.payout.id;
  assert.equal((await req(`/api/admin/payouts/${payoutId}/pay`, {
    method: 'POST', cookie: authorCookie, body: {},
  })).status, 403); // author cannot pay themselves
  const paid = await req(`/api/admin/payouts/${payoutId}/pay`, {
    method: 'POST', cookie: adminCookie, body: { reference: 'MOCK-TEST-1' },
  });
  assert.equal(paid.json.payout.status, 'paid_mock');
  assert.equal((await req(`/api/admin/payouts/${payoutId}/pay`, {
    method: 'POST', cookie: adminCookie, body: {},
  })).status, 409); // double-pay blocked
  const dash = await dashboard();
  assert.equal(dash.totals.paidOutCentimes, 10000);
  assert.equal(dash.totals.balanceCentimes, 880);
  assert.equal(dash.totals.availableCentimes, 880);
});

test('payout reject releases reservation; settings validation', async () => {
  assert.equal((await req('/api/admin/author-settings', {
    method: 'PUT', cookie: adminCookie, body: { commissionPercent: 95 },
  })).status, 400);
  const settings = await req('/api/admin/author-settings', {
    method: 'PUT', cookie: adminCookie, body: { payoutMinCentimes: 500 },
  });
  assert.equal(settings.json.settings.payoutMinCentimes, 500);
  const requested = await req('/api/author/payouts/request', {
    method: 'POST', cookie: authorCookie, body: { amountCentimes: 880 },
  });
  assert.equal(requested.status, 201);
  assert.equal(requested.json.totals.availableCentimes, 0);
  const rejected = await req(`/api/admin/payouts/${requested.json.payout.id}/reject`, {
    method: 'POST', cookie: adminCookie, body: { reason: 'later' },
  });
  assert.equal(rejected.json.payout.status, 'rejected');
  assert.equal((await dashboard()).totals.availableCentimes, 880);
  // Restore defaults for later tests / seed consistency.
  await req('/api/admin/author-settings', {
    method: 'PUT', cookie: adminCookie,
    body: { commissionPercent: 15, payoutMinCentimes: 5000 },
  });
});

test('per-author commission override applies to new sales only', async () => {
  const patched = await req('/api/admin/authors/demo-author', {
    method: 'PATCH', cookie: adminCookie, body: { commissionPercent: 20 },
  });
  assert.equal(patched.json.effectiveCommissionPercent, 20);
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: { name: 'Buyer5', email: 'buyer5@test.local', password: 'Password123' },
  });
  const placed = await req('/api/orders', {
    method: 'POST', cookie: reg.cookie, body: { bookId: newBook.id },
  });
  assert.equal(placed.status, 201);
  await req(`/api/admin/orders/${placed.json.order.id}/confirm`, {
    method: 'POST', cookie: adminCookie, body: {},
  });
  const dash = await dashboard();
  const entry = dash.ledger.find((e) => e.orderId === placed.json.order.id);
  assert.equal(entry.commissionPercent, 20);
  assert.equal(entry.commissionCentimes, 2000); // 20% of 10000
  assert.equal(entry.earningCentimes, 8000);
  // Earlier seed entries keep their 15% snapshot.
  assert.ok(dash.ledger.filter((e) => e.type === 'sale' && e.orderId === 'demo-order-paid')
    .every((e) => e.commissionPercent === 15));
  await req('/api/admin/authors/demo-author', {
    method: 'PATCH', cookie: adminCookie, body: { commissionPercent: null },
  });
  assert.equal((await dashboard()).commissionPercent, 15);
});

test('admin authors overview reconciles with ledger; platform books earn no author entry', async () => {
  // Maths book is admin/platform-owned: sale creates no author ledger entry.
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: { name: 'Buyer6', email: 'buyer6@test.local', password: 'Password123' },
  });
  const placed = await req('/api/orders', {
    method: 'POST', cookie: reg.cookie, body: { bookId: maths.id },
  });
  await req(`/api/admin/orders/${placed.json.order.id}/confirm`, {
    method: 'POST', cookie: adminCookie, body: {},
  });
  const overview = await req('/api/admin/authors', { cookie: adminCookie });
  assert.equal(overview.status, 200);
  const demo = overview.json.authors.find((a) => a.id === 'demo-author');
  const dash = await dashboard();
  assert.equal(demo.totals.earningsCentimes, dash.totals.earningsCentimes);
  assert.equal(demo.totals.earningsCentimes,
    dash.ledger.reduce((s, e) => s + e.earningCentimes, 0));
  assert.ok(!dash.ledger.some((e) => e.orderId === placed.json.order.id));
  assert.equal(overview.json.settings.commissionPercent, 15);
  const stats = await req('/api/admin/stats', { cookie: adminCookie });
  assert.ok(stats.json.authors >= 2);
  const health = await req('/api/health');
  assert.equal(health.json.phase, 5); // Phase 5A
  assert.equal(health.json.gatewayConnected, false);
});
