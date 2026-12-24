import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { DEMO_ADMIN, DEMO_READER } from '../server/seed.js';

let server;
let base;
let dataDir;
let adminCookie;
let demoCookie; // owns books[0..1] via grant, pending demo order on books[2]
let buyerCookie;
let buyerId;
let otherCookie;
let books; // published: habit 4900, marketing 7900, maths 5900, maze 3900
let maths;
let maze;
let habit;
let mainOrderId;

const req = async (p, { method = 'GET', body, cookie } = {}) => {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch { /* pdf etc. */ }
  return { status: res.status, json, buf, cookie: res.headers.get('set-cookie')?.split(';')[0] };
};

const couponByCode = async (code) => {
  const r = await req('/api/admin/coupons', { cookie: adminCookie });
  return r.json.coupons.find((c) => c.code === code);
};

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitabos-p3-test-'));
  const app = await createApp({ dataDir });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;

  adminCookie = (await req('/api/auth/login', { method: 'POST', body: DEMO_ADMIN })).cookie;
  demoCookie = (await req('/api/auth/login', { method: 'POST', body: DEMO_READER })).cookie;
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: { name: 'Buyer', email: 'buyer@test.local', password: 'Password123' },
  });
  buyerCookie = reg.cookie;
  buyerId = reg.json.user.id;
  otherCookie = (await req('/api/auth/register', {
    method: 'POST',
    body: { name: 'Other', email: 'other3@test.local', password: 'Password123' },
  })).cookie;

  books = (await req('/api/books')).json.books;
  [habit, , maths, maze] = books;
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('seed: demo coupons + pending demo order, library still 2, no access from pending', async () => {
  const coupons = await req('/api/admin/coupons', { cookie: adminCookie });
  assert.deepEqual(coupons.json.coupons.map((c) => c.code).sort(), ['FIXED20', 'WELCOME10']);
  assert.ok(coupons.json.coupons.every((c) => c.usedCount === 0 && c.active));

  const orders = await req('/api/orders', { cookie: demoCookie });
  assert.equal(orders.json.orders.length, 1);
  const demo = orders.json.orders[0];
  assert.equal(demo.status, 'pending_payment');
  assert.equal(demo.items[0].bookId, maths.id);
  assert.equal(demo.totalCentimes, 5900);
  assert.equal(demo.paymentMethod, 'manual_mock');
  assert.equal(demo.paymentReference, 'DEMO-REF-001');

  // Pending order grants NO access; library unchanged from Phase 2.
  assert.equal((await req(`/api/books/${maths.id}/file`, { cookie: demoCookie })).status, 403);
  assert.equal((await req('/api/library', { cookie: demoCookie })).json.items.length, 2);

  const outbox = await req('/api/admin/email-outbox', { cookie: adminCookie });
  assert.equal(outbox.json.connected, false);
  assert.ok(outbox.json.emails.length >= 1);
  assert.ok(outbox.json.emails.every((e) => e.status === 'not_connected'));
});

test('cart rules: auth, duplicate, owned, pending-order and admin blocks', async () => {
  assert.equal((await req('/api/cart')).status, 401);
  assert.equal((await req('/api/cart/items', { method: 'POST', body: { bookId: maze.id } })).status, 401);

  const added = await req('/api/cart/items', { method: 'POST', cookie: buyerCookie, body: { bookId: maze.id } });
  assert.equal(added.status, 201);
  assert.equal(added.json.subtotalCentimes, 3900);
  assert.equal(added.json.items[0].book.inCart, true);

  assert.equal((await req('/api/cart/items', {
    method: 'POST', cookie: buyerCookie, body: { bookId: maze.id },
  })).status, 409); // duplicate

  assert.equal((await req('/api/cart/items', {
    method: 'POST', cookie: demoCookie, body: { bookId: habit.id },
  })).status, 409); // already owned
  assert.equal((await req('/api/cart/items', {
    method: 'POST', cookie: demoCookie, body: { bookId: maths.id },
  })).status, 409); // pending order contains it
  assert.equal((await req('/api/cart/items', {
    method: 'POST', cookie: adminCookie, body: { bookId: maze.id },
  })).status, 403); // admin reads everything already

  const adminBooks = await req('/api/admin/books', { cookie: adminCookie });
  const draft = adminBooks.json.books.find((b) => b.status === 'draft');
  assert.equal((await req('/api/cart/items', {
    method: 'POST', cookie: buyerCookie, body: { bookId: draft.id },
  })).status, 404); // unpublished not buyable

  const removed = await req(`/api/cart/items/${maze.id}`, { method: 'DELETE', cookie: buyerCookie });
  assert.equal(removed.json.items.length, 0);
  assert.equal((await req(`/api/cart/items/${maze.id}`, { method: 'DELETE', cookie: buyerCookie })).status, 404);
});

test('checkout with percent coupon: snapshot math, cart cleared, NO access while pending', async () => {
  await req('/api/cart/items', { method: 'POST', cookie: buyerCookie, body: { bookId: maths.id } });
  await req('/api/cart/items', { method: 'POST', cookie: buyerCookie, body: { bookId: maze.id } });

  const preview = await req('/api/coupons/validate', {
    method: 'POST', cookie: buyerCookie, body: { code: 'welcome10' },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.subtotalCentimes, 9800); // 5900 + 3900
  assert.equal(preview.json.discountCentimes, 980); // 10% exact
  assert.equal(preview.json.totalCentimes, 8820);

  const fixed = await req('/api/coupons/validate', {
    method: 'POST', cookie: buyerCookie, body: { code: 'FIXED20' },
  });
  assert.equal(fixed.json.discountCentimes, 2000);
  assert.equal(fixed.json.totalCentimes, 7800);

  assert.equal((await req('/api/coupons/validate', {
    method: 'POST', cookie: buyerCookie, body: { code: 'NOPE' },
  })).status, 400);

  const created = await req('/api/orders', {
    method: 'POST', cookie: buyerCookie, body: { couponCode: 'WELCOME10' },
  });
  assert.equal(created.status, 201);
  const order = created.json.order;
  mainOrderId = order.id;
  assert.equal(order.status, 'pending_payment');
  assert.equal(order.subtotalCentimes, 9800);
  assert.equal(order.discountCentimes, 980);
  assert.equal(order.totalCentimes, 8820);
  assert.equal(order.subtotalCentimes - order.discountCentimes, order.totalCentimes);
  assert.deepEqual(order.items.map((i) => i.priceCentimes).sort((a, b) => a - b), [3900, 5900]);
  assert.equal(order.couponCode, 'WELCOME10');
  assert.equal(created.json.payment.gatewayConnected, false);
  assert.match(created.json.payment.instructions, /MANUAL \/ MOCK/);

  assert.equal((await req('/api/cart', { cookie: buyerCookie })).json.items.length, 0);
  // Pending grants NO access and does not count coupon usage yet.
  assert.equal((await req(`/api/books/${maze.id}/file`, { cookie: buyerCookie })).status, 403);
  assert.equal((await req(`/api/books/${maths.id}/file`, { cookie: buyerCookie })).status, 403);
  assert.equal((await couponByCode('WELCOME10')).usedCount, 0);

  const outbox = await req('/api/admin/email-outbox', { cookie: adminCookie });
  assert.ok(outbox.json.emails.some((e) => e.type === 'order_created' && e.orderId === order.id));
});

test('order snapshot is immutable when the book price changes later', async () => {
  const patched = await req(`/api/admin/books/${maze.id}`, {
    method: 'PATCH', cookie: adminCookie, body: { priceCentimes: 9900 },
  });
  assert.equal(patched.json.book.priceCentimes, 9900);
  const order = (await req(`/api/orders/${mainOrderId}`, { cookie: buyerCookie })).json.order;
  assert.equal(order.items.find((i) => i.bookId === maze.id).priceCentimes, 3900);
  assert.equal(order.totalCentimes, 8820);
  await req(`/api/admin/books/${maze.id}`, {
    method: 'PATCH', cookie: adminCookie, body: { priceCentimes: 3900 },
  });
});

test('payment reference + admin confirm grants access; double-confirm idempotent', async () => {
  assert.equal((await req(`/api/orders/${mainOrderId}/payment-reference`, {
    method: 'POST', cookie: otherCookie, body: { reference: 'X' },
  })).status, 404); // not their order
  assert.equal((await req(`/api/orders/${mainOrderId}/payment-reference`, {
    method: 'POST', cookie: buyerCookie, body: { reference: '  ' },
  })).status, 400);

  const submitted = await req(`/api/orders/${mainOrderId}/payment-reference`, {
    method: 'POST', cookie: buyerCookie, body: { reference: 'TRF-123', note: 'sent today' },
  });
  assert.equal(submitted.json.order.paymentReference, 'TRF-123');
  assert.ok(submitted.json.order.paymentSubmittedAt);
  // Still no access before admin confirmation.
  assert.equal((await req(`/api/books/${maze.id}/file`, { cookie: buyerCookie })).status, 403);

  assert.equal((await req(`/api/admin/orders/${mainOrderId}/confirm`, {
    method: 'POST', cookie: buyerCookie,
  })).status, 403); // reader cannot confirm own payment

  const confirmed = await req(`/api/admin/orders/${mainOrderId}/confirm`, {
    method: 'POST', cookie: adminCookie,
  });
  assert.equal(confirmed.json.order.status, 'paid');
  assert.equal(confirmed.json.alreadyPaid, false);
  assert.ok(confirmed.json.order.paidAt && confirmed.json.order.paidBy);

  assert.equal((await req(`/api/books/${maze.id}/file`, { cookie: buyerCookie })).status, 200);
  assert.equal((await req(`/api/books/${maths.id}/file`, { cookie: buyerCookie })).status, 200);
  const library = await req('/api/library', { cookie: buyerCookie });
  assert.equal(library.json.items.length, 2);
  assert.ok(library.json.items.every((i) => i.entitlement.source === 'order'));
  assert.equal((await couponByCode('WELCOME10')).usedCount, 1); // counted on paid only

  const again = await req(`/api/admin/orders/${mainOrderId}/confirm`, {
    method: 'POST', cookie: adminCookie,
  });
  assert.equal(again.json.alreadyPaid, true);
  const ents = await req('/api/admin/entitlements', { cookie: adminCookie });
  assert.equal(ents.json.entitlements.filter(
    (e) => e.userId === buyerId && e.source === 'order' && !e.revokedAt,
  ).length, 2); // no duplicates
  assert.equal((await couponByCode('WELCOME10')).usedCount, 1); // not double-counted

  const outbox = await req('/api/admin/email-outbox', { cookie: adminCookie });
  assert.ok(outbox.json.emails.some((e) => e.type === 'payment_confirmed' && e.orderId === mainOrderId));
  assert.ok(outbox.json.emails.some((e) => e.type === 'payment_reference_submitted' && e.orderId === mainOrderId));
});

test('refund revokes order access + coupon use; buyer can buy again after', async () => {
  assert.equal((await req(`/api/admin/orders/${mainOrderId}/refund`, {
    method: 'POST', cookie: buyerCookie, body: { reason: 'please' },
  })).status, 403);

  const refunded = await req(`/api/admin/orders/${mainOrderId}/refund`, {
    method: 'POST', cookie: adminCookie, body: { reason: 'buyer asked' },
  });
  assert.equal(refunded.json.order.status, 'refunded');
  assert.equal(refunded.json.order.refundReason, 'buyer asked');
  assert.ok(refunded.json.order.refundedAt && refunded.json.order.refundedBy);

  assert.equal((await req(`/api/books/${maze.id}/file`, { cookie: buyerCookie })).status, 403);
  assert.equal((await req('/api/library', { cookie: buyerCookie })).json.items.length, 0);
  assert.equal((await couponByCode('WELCOME10')).usedCount, 0); // use released

  const again = await req(`/api/admin/orders/${mainOrderId}/refund`, {
    method: 'POST', cookie: adminCookie, body: {},
  });
  assert.equal(again.json.alreadyRefunded, true);
  assert.equal((await req(`/api/admin/orders/${mainOrderId}/confirm`, {
    method: 'POST', cookie: adminCookie,
  })).status, 409); // refunded cannot be confirmed

  // Refunded book can be bought again.
  const readded = await req('/api/cart/items', {
    method: 'POST', cookie: buyerCookie, body: { bookId: maze.id },
  });
  assert.equal(readded.status, 201);
  await req(`/api/cart/items/${maze.id}`, { method: 'DELETE', cookie: buyerCookie });
});

test('cancel releases coupon reservation; maxUses enforced; paid cannot cancel', async () => {
  const created = await req('/api/admin/coupons', {
    method: 'POST', cookie: adminCookie,
    body: { code: 'ONEUSE', type: 'percent', value: 50, maxUses: 1 },
  });
  assert.equal(created.status, 201);

  const first = await req('/api/orders', {
    method: 'POST', cookie: buyerCookie, body: { bookId: maze.id, couponCode: 'ONEUSE' },
  });
  assert.equal(first.status, 201);
  assert.equal(first.json.order.discountCentimes, 1950); // 50% of 3900
  assert.equal(first.json.order.totalCentimes, 1950);

  // Pending order reserves the single use.
  assert.equal((await req('/api/orders', {
    method: 'POST', cookie: otherCookie, body: { bookId: maze.id, couponCode: 'ONEUSE' },
  })).status, 400);

  const cancelled = await req(`/api/orders/${first.json.order.id}/cancel`, {
    method: 'POST', cookie: buyerCookie,
  });
  assert.equal(cancelled.json.order.status, 'cancelled');
  assert.equal((await couponByCode('ONEUSE')).usedCount, 0);

  // Reservation released: the other reader can now use it.
  const second = await req('/api/orders', {
    method: 'POST', cookie: otherCookie, body: { bookId: maze.id, couponCode: 'ONEUSE' },
  });
  assert.equal(second.status, 201);
  await req(`/api/admin/orders/${second.json.order.id}/confirm`, { method: 'POST', cookie: adminCookie });
  assert.equal((await couponByCode('ONEUSE')).usedCount, 1);
  assert.equal((await req(`/api/books/${maze.id}/file`, { cookie: otherCookie })).status, 200);

  // Paid order cannot be cancelled by reader or admin — refund is the path.
  assert.equal((await req(`/api/orders/${second.json.order.id}/cancel`, {
    method: 'POST', cookie: otherCookie,
  })).status, 409);
  assert.equal((await req(`/api/admin/orders/${second.json.order.id}/cancel`, {
    method: 'POST', cookie: adminCookie,
  })).status, 409);

  await req(`/api/admin/orders/${second.json.order.id}/refund`, {
    method: 'POST', cookie: adminCookie, body: { reason: 'cleanup' },
  });
  assert.equal((await couponByCode('ONEUSE')).usedCount, 0);
});

test('coupon admin CRUD validation: percent range, duplicate, expired, inactive, delete rules', async () => {
  assert.equal((await req('/api/admin/coupons', {
    method: 'POST', cookie: buyerCookie, body: { code: 'X1', type: 'percent', value: 10 },
  })).status, 403);
  assert.equal((await req('/api/admin/coupons', {
    method: 'POST', cookie: adminCookie, body: { code: 'TOOMUCH', type: 'percent', value: 101 },
  })).status, 400);
  assert.equal((await req('/api/admin/coupons', {
    method: 'POST', cookie: adminCookie, body: { code: 'WELCOME10', type: 'percent', value: 5 },
  })).status, 409);

  const expired = await req('/api/admin/coupons', {
    method: 'POST', cookie: adminCookie,
    body: { code: 'OLDCODE', type: 'fixed', value: 500, expiresAt: '2020-01-01T00:00:00.000Z' },
  });
  assert.equal(expired.status, 201);
  assert.equal((await req('/api/coupons/validate', {
    method: 'POST', cookie: buyerCookie, body: { code: 'OLDCODE', subtotalCentimes: 3900 },
  })).status, 400);

  const welcome = await couponByCode('WELCOME10');
  await req(`/api/admin/coupons/${welcome.id}`, {
    method: 'PATCH', cookie: adminCookie, body: { active: false },
  });
  assert.equal((await req('/api/coupons/validate', {
    method: 'POST', cookie: buyerCookie, body: { code: 'WELCOME10', subtotalCentimes: 3900 },
  })).status, 400);
  await req(`/api/admin/coupons/${welcome.id}`, {
    method: 'PATCH', cookie: adminCookie, body: { active: true },
  });

  // Used in orders -> cannot delete, deactivate instead.
  assert.equal((await req(`/api/admin/coupons/${welcome.id}`, {
    method: 'DELETE', cookie: adminCookie,
  })).status, 409);
  const unused = await couponByCode('OLDCODE');
  assert.equal((await req(`/api/admin/coupons/${unused.id}`, {
    method: 'DELETE', cookie: adminCookie,
  })).status, 200);
});

test('discount math: fixed capped at subtotal, percent rounds half-up to centime', async () => {
  await req('/api/admin/coupons', {
    method: 'POST', cookie: adminCookie, body: { code: 'BIGFIXED', type: 'fixed', value: 999999 },
  });
  const capped = await req('/api/coupons/validate', {
    method: 'POST', cookie: buyerCookie, body: { code: 'BIGFIXED', subtotalCentimes: 3900 },
  });
  assert.equal(capped.json.discountCentimes, 3900);
  assert.equal(capped.json.totalCentimes, 0);

  await req('/api/admin/coupons', {
    method: 'POST', cookie: adminCookie, body: { code: 'P10', type: 'percent', value: 10 },
  });
  const odd = await req('/api/coupons/validate', {
    method: 'POST', cookie: buyerCookie, body: { code: 'P10', subtotalCentimes: 3333 },
  });
  assert.equal(odd.json.discountCentimes, 333); // 333.3 -> 333
  assert.equal(odd.json.totalCentimes, 3000);
  const half = await req('/api/coupons/validate', {
    method: 'POST', cookie: buyerCookie, body: { code: 'P10', subtotalCentimes: 3335 },
  });
  assert.equal(half.json.discountCentimes, 334); // 333.5 -> 334 half-up
});

test('order isolation, guards, empty cart, buy-now pending double-buy block', async () => {
  assert.equal((await req('/api/orders')).status, 401);
  assert.equal((await req('/api/admin/orders', { cookie: buyerCookie })).status, 403);
  assert.equal((await req(`/api/orders/${mainOrderId}`, { cookie: otherCookie })).status, 404);

  const mine = await req('/api/orders', { cookie: buyerCookie });
  assert.ok(mine.json.orders.every((o) => o.userId === buyerId));
  assert.ok(mine.json.orders.length >= 2);

  const pending = await req('/api/admin/orders?status=pending_payment', { cookie: adminCookie });
  assert.ok(pending.json.orders.every((o) => o.status === 'pending_payment'));
  assert.ok(pending.json.orders[0].user?.email); // admin sees buyer

  assert.equal((await req('/api/orders', { method: 'POST', cookie: buyerCookie, body: {} })).status, 400); // empty cart

  const buyNow = await req('/api/orders', {
    method: 'POST', cookie: otherCookie, body: { bookId: habit.id },
  });
  assert.equal(buyNow.status, 201);
  assert.equal(buyNow.json.order.totalCentimes, 4900);
  // Same book again while pending: blocked both ways.
  assert.equal((await req('/api/orders', {
    method: 'POST', cookie: otherCookie, body: { bookId: habit.id },
  })).status, 409);
  assert.equal((await req('/api/cart/items', {
    method: 'POST', cookie: otherCookie, body: { bookId: habit.id },
  })).status, 409);
  const detail = await req(`/api/books/${habit.id}`, { cookie: otherCookie });
  assert.equal(detail.json.book.pendingOrder, true);
  assert.equal(detail.json.book.entitled, false);

  await req(`/api/orders/${buyNow.json.order.id}/cancel`, { method: 'POST', cookie: otherCookie });
});

test('free order (100% coupon): stays pending, admin confirm unlocks — no auto-grant', async () => {
  await req('/api/admin/coupons', {
    method: 'POST', cookie: adminCookie, body: { code: 'FREE100', type: 'percent', value: 100 },
  });
  const created = await req('/api/orders', {
    method: 'POST', cookie: buyerCookie, body: { bookId: habit.id, couponCode: 'FREE100' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.order.subtotalCentimes, 4900);
  assert.equal(created.json.order.discountCentimes, 4900);
  assert.equal(created.json.order.totalCentimes, 0);
  assert.equal(created.json.order.status, 'pending_payment'); // decision: no auto-grant
  assert.equal((await req(`/api/books/${habit.id}/file`, { cookie: buyerCookie })).status, 403);

  await req(`/api/admin/orders/${created.json.order.id}/confirm`, { method: 'POST', cookie: adminCookie });
  assert.equal((await req(`/api/books/${habit.id}/file`, { cookie: buyerCookie })).status, 200);
});

test('payment instructions: placeholder labelled manual/mock, admin can edit', async () => {
  const beforeEdit = await req('/api/payment-instructions', { cookie: buyerCookie });
  assert.equal(beforeEdit.json.gatewayConnected, false);
  assert.equal(beforeEdit.json.method, 'manual_mock');
  assert.match(beforeEdit.json.instructions, /no real money moves/);
  assert.match(beforeEdit.json.instructions, /ADMIN: put your real bank details here later/);

  assert.equal((await req('/api/admin/settings', {
    method: 'PUT', cookie: buyerCookie, body: { paymentInstructions: 'hack' },
  })).status, 403);

  await req('/api/admin/settings', {
    method: 'PUT', cookie: adminCookie,
    body: { paymentInstructions: 'Manual payment: contact the admin for transfer details (demo).' },
  });
  const afterEdit = await req('/api/payment-instructions', { cookie: buyerCookie });
  assert.match(afterEdit.json.instructions, /contact the admin/);

  const stats = await req('/api/admin/stats', { cookie: adminCookie });
  assert.ok(stats.json.ordersPaid >= 1);
  assert.ok(Number.isInteger(stats.json.revenueCentimes));
});
