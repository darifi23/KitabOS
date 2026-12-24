// Phase 3 commerce — LOCAL ONLY, manual/mock payment.
// No payment gateway is connected and no real money moves. A checkout only
// creates a pending_payment order; a book is unlocked (entitlement
// source: 'order') ONLY after an admin manually confirms payment.
// Money is integer centimes MAD everywhere; order items snapshot the
// title/price at purchase so later price changes never alter an order.
import { id } from './store.js';
import { recordOrderEarnings, reverseOrderEarnings } from './authors.js';

export const ORDER_STATUSES = ['pending_payment', 'paid', 'refunded', 'cancelled'];

export const PAYMENT_INSTRUCTIONS_PLACEHOLDER =
  'MANUAL / MOCK PAYMENT (Phase 3 local demo — no gateway connected, no real money moves). ' +
  'Placeholder instructions: pay by bank transfer to [ADMIN: put your real bank details here later — ' +
  'none are configured], then submit your transfer reference on the order page. ' +
  'An admin confirms manually and only then is the book unlocked in your library.';

// Discount math, integer centimes. Percent coupons round half-up to the
// nearest centime (Math.round); fixed coupons are exact centimes. The
// discount can never exceed the subtotal, so the total is never negative.
export function computeDiscountCentimes(subtotalCentimes, coupon) {
  if (!coupon || subtotalCentimes <= 0) return 0;
  const raw = coupon.type === 'percent'
    ? Math.round((subtotalCentimes * coupon.value) / 100)
    : coupon.value;
  return Math.max(0, Math.min(raw, subtotalCentimes));
}

export function registerCommerce(app, ctx) {
  const { store, requireAuth, requireAdmin, publicBook, activeEntitlement } = ctx;
  const db = () => store.db;
  const now = () => new Date().toISOString();

  const paymentInstructions = () =>
    db().settings?.paymentInstructions?.trim() || PAYMENT_INSTRUCTIONS_PLACEHOLDER;

  // Mock email: recorded in an outbox labelled NOT CONNECTED. Nothing is
  // ever sent; the admin can inspect the outbox in the dashboard.
  const queueMockEmail = ({ toUser, type, subject, body, orderId = null }) => {
    db().emailOutbox.push({
      id: id(), toUserId: toUser?.id || null, toEmail: toUser?.email || null,
      type, subject, body, orderId, status: 'not_connected', createdAt: now(),
    });
  };

  const pendingOrderWithBook = (userId, bookId, exceptOrderId = null) =>
    db().orders.find((o) => o.userId === userId && o.status === 'pending_payment'
      && o.id !== exceptOrderId && o.items.some((i) => i.bookId === bookId)) || null;

  const cartItemsOf = (userId) => db().cartItems.filter((c) => c.userId === userId);

  const cartView = (user) => {
    const items = cartItemsOf(user.id).map((c) => {
      const book = db().books.find((b) => b.id === c.bookId);
      return {
        id: c.id, bookId: c.bookId, addedAt: c.addedAt,
        available: Boolean(book && book.status === 'published'
          && !activeEntitlement(user.id, c.bookId)
          && !pendingOrderWithBook(user.id, c.bookId)),
        book: book ? publicBook(book, user) : null,
      };
    });
    const subtotalCentimes = items
      .filter((i) => i.available)
      .reduce((sum, i) => sum + i.book.priceCentimes, 0);
    return { items, subtotalCentimes, currency: 'MAD' };
  };

  const publicOrder = (order, { withUser = false } = {}) => {
    const user = withUser ? db().users.find((u) => u.id === order.userId) : null;
    return {
      ...order,
      ...(withUser
        ? { user: user ? { id: user.id, name: user.name, email: user.email } : null }
        : {}),
    };
  };

  const findOwnOrder = (req) =>
    db().orders.find((o) => o.id === req.params.id && o.userId === req.user.id) || null;

  // --- coupon validation (shared by preview + checkout) ---
  // Usage rule (documented decision): coupon.usedCount counts PAID orders
  // only. A pending order reserves a use for the maxUses check, so the
  // limit cannot be oversubscribed; cancelling releases the reservation,
  // refunding a paid order releases the counted use.
  const validateCoupon = (code, subtotalCentimes) => {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) return { error: 'coupon code required' };
    const coupon = db().coupons.find((c) => c.code === clean);
    if (!coupon) return { error: 'coupon not found' };
    if (!coupon.active) return { error: 'coupon is inactive' };
    if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < Date.now()) {
      return { error: 'coupon expired' };
    }
    if (coupon.maxUses !== null && coupon.maxUses !== undefined) {
      const reserved = db().orders.filter(
        (o) => o.couponId === coupon.id && o.status === 'pending_payment',
      ).length;
      if (coupon.usedCount + reserved >= coupon.maxUses) {
        return { error: 'coupon usage limit reached' };
      }
    }
    return { coupon, discountCentimes: computeDiscountCentimes(subtotalCentimes, coupon) };
  };

  const publicCoupon = (c) => ({ ...c });

  // --- cart ---
  app.get('/api/cart', requireAuth, (req, res) => res.json(cartView(req.user)));

  app.post('/api/cart/items', requireAuth, (req, res) => {
    if (req.user.role === 'admin') {
      return res.status(403).json({ error: 'admins can already read every book' });
    }
    const book = db().books.find((b) => b.id === req.body?.bookId);
    if (!book || book.status !== 'published') {
      return res.status(404).json({ error: 'book not found' });
    }
    if (book.authorId === req.user.id) {
      return res.status(409).json({ error: 'you cannot buy your own book' });
    }
    if (activeEntitlement(req.user.id, book.id)) {
      return res.status(409).json({ error: 'you already own this book' });
    }
    if (pendingOrderWithBook(req.user.id, book.id)) {
      return res.status(409).json({ error: 'a pending order already contains this book' });
    }
    if (cartItemsOf(req.user.id).some((c) => c.bookId === book.id)) {
      return res.status(409).json({ error: 'book already in cart' });
    }
    db().cartItems.push({ id: id(), userId: req.user.id, bookId: book.id, addedAt: now() });
    store.save();
    res.status(201).json(cartView(req.user));
  });

  app.delete('/api/cart/items/:bookId', requireAuth, (req, res) => {
    const before = db().cartItems.length;
    db().cartItems = db().cartItems.filter(
      (c) => !(c.userId === req.user.id && c.bookId === req.params.bookId),
    );
    if (db().cartItems.length === before) {
      return res.status(404).json({ error: 'book not in cart' });
    }
    store.save();
    res.json(cartView(req.user));
  });

  // --- coupon preview against the current cart (checkout re-validates) ---
  app.post('/api/coupons/validate', requireAuth, (req, res) => {
    const { subtotalCentimes } = cartView(req.user);
    const subtotal = Number.isInteger(req.body?.subtotalCentimes)
      ? req.body.subtotalCentimes : subtotalCentimes;
    const result = validateCoupon(req.body?.code, subtotal);
    if (result.error) return res.status(400).json({ error: result.error });
    res.json({
      code: result.coupon.code, type: result.coupon.type, value: result.coupon.value,
      subtotalCentimes: subtotal, discountCentimes: result.discountCentimes,
      totalCentimes: subtotal - result.discountCentimes, currency: 'MAD',
    });
  });

  app.get('/api/payment-instructions', requireAuth, (req, res) =>
    res.json({
      method: 'manual_mock', gatewayConnected: false,
      instructions: paymentInstructions(),
    }));

  // --- checkout: create a pending order (NO access granted here) ---
  app.post('/api/orders', requireAuth, (req, res) => {
    if (req.user.role === 'admin') {
      return res.status(403).json({ error: 'admins can already read every book' });
    }
    const { bookId, couponCode } = req.body || {};
    let books;
    if (bookId) {
      const book = db().books.find((b) => b.id === bookId);
      if (!book || book.status !== 'published') {
        return res.status(404).json({ error: 'book not found' });
      }
      books = [book];
    } else {
      books = cartItemsOf(req.user.id)
        .map((c) => db().books.find((b) => b.id === c.bookId))
        .filter(Boolean);
      if (books.length === 0) return res.status(400).json({ error: 'cart is empty' });
    }
    for (const book of books) {
      if (book.status !== 'published') {
        return res.status(409).json({ error: `book no longer available: ${book.title.en || book.id}` });
      }
      if (book.authorId === req.user.id) {
        return res.status(409).json({ error: 'you cannot buy your own book' });
      }
      if (activeEntitlement(req.user.id, book.id)) {
        return res.status(409).json({ error: 'you already own a book in this order' });
      }
      if (pendingOrderWithBook(req.user.id, book.id)) {
        return res.status(409).json({ error: 'a pending order already contains a book in this order' });
      }
    }
    const items = books.map((b) => ({
      bookId: b.id, title: b.title, authorName: b.authorName, authorId: b.authorId, priceCentimes: b.priceCentimes,
    }));
    const subtotalCentimes = items.reduce((sum, i) => sum + i.priceCentimes, 0);
    let coupon = null;
    let discountCentimes = 0;
    if (couponCode) {
      const result = validateCoupon(couponCode, subtotalCentimes);
      if (result.error) return res.status(400).json({ error: result.error });
      coupon = result.coupon;
      discountCentimes = result.discountCentimes;
    }
    const totalCentimes = subtotalCentimes - discountCentimes;
    const order = {
      id: id(),
      number: `KB-${1001 + db().orders.length}`,
      userId: req.user.id,
      items,
      subtotalCentimes, discountCentimes, totalCentimes, currency: 'MAD',
      couponId: coupon?.id || null, couponCode: coupon?.code || null,
      status: 'pending_payment',
      paymentMethod: 'manual_mock',
      paymentReference: null, paymentNote: null, paymentSubmittedAt: null,
      createdAt: now(), paidAt: null, paidBy: null,
      cancelledAt: null, cancelledBy: null,
      refundedAt: null, refundedBy: null, refundReason: null,
      history: [{ status: 'pending_payment', at: now(), by: req.user.id, note: 'order created (manual/mock payment)' }],
    };
    db().orders.push(order);
    // Ordered books leave the cart; the cart is otherwise untouched.
    const orderedIds = new Set(books.map((b) => b.id));
    db().cartItems = db().cartItems.filter(
      (c) => !(c.userId === req.user.id && orderedIds.has(c.bookId)),
    );
    queueMockEmail({
      toUser: req.user, type: 'order_created', orderId: order.id,
      subject: `KitabOS order ${order.number} — payment instructions (mock, not sent)`,
      body: `Order ${order.number}: total ${totalCentimes} centimes MAD. ${paymentInstructions()}`,
    });
    store.save();
    res.status(201).json({
      order: publicOrder(order),
      payment: { method: 'manual_mock', gatewayConnected: false, instructions: paymentInstructions() },
    });
  });

  // --- reader orders ---
  app.get('/api/orders', requireAuth, (req, res) =>
    res.json({
      orders: db().orders
        .filter((o) => o.userId === req.user.id)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .map((o) => publicOrder(o)),
    }));

  app.get('/api/orders/:id', requireAuth, (req, res) => {
    const order = findOwnOrder(req);
    if (!order) return res.status(404).json({ error: 'order not found' });
    res.json({
      order: publicOrder(order),
      payment: { method: 'manual_mock', gatewayConnected: false, instructions: paymentInstructions() },
    });
  });

  app.post('/api/orders/:id/payment-reference', requireAuth, (req, res) => {
    const order = findOwnOrder(req);
    if (!order) return res.status(404).json({ error: 'order not found' });
    if (order.status !== 'pending_payment') {
      return res.status(409).json({ error: `order is ${order.status}, payment reference not accepted` });
    }
    const reference = String(req.body?.reference || '').trim();
    if (!reference) return res.status(400).json({ error: 'payment reference required' });
    order.paymentReference = reference.slice(0, 200);
    order.paymentNote = String(req.body?.note || '').trim().slice(0, 500) || null;
    order.paymentSubmittedAt = now();
    order.history.push({ status: 'pending_payment', at: now(), by: req.user.id, note: 'payment reference submitted' });
    const admin = db().users.find((u) => u.role === 'admin');
    queueMockEmail({
      toUser: admin, type: 'payment_reference_submitted', orderId: order.id,
      subject: `KitabOS order ${order.number} — payment reference submitted (mock, not sent)`,
      body: `Reader ${req.user.email} submitted reference "${order.paymentReference}" for order ${order.number} (${order.totalCentimes} centimes MAD). Confirm manually in the admin panel.`,
    });
    store.save();
    res.json({ order: publicOrder(order) });
  });

  const cancelOrder = (order, byUserId) => {
    order.status = 'cancelled';
    order.cancelledAt = now();
    order.cancelledBy = byUserId;
    order.history.push({ status: 'cancelled', at: now(), by: byUserId, note: 'pending order cancelled; coupon reservation released' });
  };

  app.post('/api/orders/:id/cancel', requireAuth, (req, res) => {
    const order = findOwnOrder(req);
    if (!order) return res.status(404).json({ error: 'order not found' });
    if (order.status !== 'pending_payment') {
      return res.status(409).json({ error: `only a pending order can be cancelled (order is ${order.status})` });
    }
    cancelOrder(order, req.user.id);
    store.save();
    res.json({ order: publicOrder(order) });
  });

  // --- admin orders ---
  app.get('/api/admin/orders', requireAdmin, (req, res) => {
    let orders = [...db().orders].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    if (req.query.status) orders = orders.filter((o) => o.status === req.query.status);
    res.json({ orders: orders.map((o) => publicOrder(o, { withUser: true })) });
  });

  app.get('/api/admin/orders/:id', requireAdmin, (req, res) => {
    const order = db().orders.find((o) => o.id === req.params.id);
    if (!order) return res.status(404).json({ error: 'order not found' });
    res.json({ order: publicOrder(order, { withUser: true }) });
  });

  // Confirm manual payment: the ONLY moment access is granted.
  // Idempotent: confirming an already-paid order changes nothing.
  app.post('/api/admin/orders/:id/confirm', requireAdmin, (req, res) => {
    const order = db().orders.find((o) => o.id === req.params.id);
    if (!order) return res.status(404).json({ error: 'order not found' });
    if (order.status === 'paid') {
      return res.json({ order: publicOrder(order, { withUser: true }), alreadyPaid: true });
    }
    if (order.status !== 'pending_payment') {
      return res.status(409).json({ error: `cannot confirm a ${order.status} order` });
    }
    order.status = 'paid';
    order.paidAt = now();
    order.paidBy = req.user.id;
    order.history.push({ status: 'paid', at: now(), by: req.user.id, note: 'manual payment confirmed by admin' });
    for (const item of order.items) {
      if (!activeEntitlement(order.userId, item.bookId)) {
        db().entitlements.push({
          id: id(), userId: order.userId, bookId: item.bookId, source: 'order',
          orderId: order.id, grantedBy: req.user.id, grantedAt: now(),
          revokedAt: null, revokedBy: null,
        });
      }
    }
    if (order.couponId) {
      const coupon = db().coupons.find((c) => c.id === order.couponId);
      if (coupon) coupon.usedCount += 1; // usage counted on paid orders only
    }
    // Phase 4: author earnings ledger posts only now (paid), never at checkout.
    recordOrderEarnings(store, order);
    const buyer = db().users.find((u) => u.id === order.userId);
    queueMockEmail({
      toUser: buyer, type: 'payment_confirmed', orderId: order.id,
      subject: `KitabOS order ${order.number} — payment confirmed (mock, not sent)`,
      body: `Your manual payment for order ${order.number} was confirmed. The book(s) are now in your library.`,
    });
    store.save();
    res.json({ order: publicOrder(order, { withUser: true }), alreadyPaid: false });
  });

  app.post('/api/admin/orders/:id/cancel', requireAdmin, (req, res) => {
    const order = db().orders.find((o) => o.id === req.params.id);
    if (!order) return res.status(404).json({ error: 'order not found' });
    if (order.status !== 'pending_payment') {
      return res.status(409).json({ error: `only a pending order can be cancelled (order is ${order.status})` });
    }
    cancelOrder(order, req.user.id);
    store.save();
    res.json({ order: publicOrder(order, { withUser: true }) });
  });

  // Refund: revokes ONLY this order's entitlements (an admin_grant for the
  // same book, if any, is untouched) and releases the coupon use.
  app.post('/api/admin/orders/:id/refund', requireAdmin, (req, res) => {
    const order = db().orders.find((o) => o.id === req.params.id);
    if (!order) return res.status(404).json({ error: 'order not found' });
    if (order.status === 'refunded') {
      return res.json({ order: publicOrder(order, { withUser: true }), alreadyRefunded: true });
    }
    if (order.status !== 'paid') {
      return res.status(409).json({ error: `only a paid order can be refunded (order is ${order.status})` });
    }
    const reason = String(req.body?.reason || '').trim().slice(0, 500) || null;
    order.status = 'refunded';
    order.refundedAt = now();
    order.refundedBy = req.user.id;
    order.refundReason = reason;
    order.history.push({ status: 'refunded', at: now(), by: req.user.id, note: reason || 'refund recorded by admin (manual/mock — no gateway)' });
    for (const e of db().entitlements) {
      if (e.source === 'order' && e.orderId === order.id && !e.revokedAt) {
        e.revokedAt = now();
        e.revokedBy = req.user.id;
      }
    }
    if (order.couponId) {
      const coupon = db().coupons.find((c) => c.id === order.couponId);
      if (coupon) coupon.usedCount = Math.max(0, coupon.usedCount - 1);
    }
    // Phase 4: refund appends negative earnings reversals (history kept).
    reverseOrderEarnings(store, order);
    const buyer = db().users.find((u) => u.id === order.userId);
    queueMockEmail({
      toUser: buyer, type: 'order_refunded', orderId: order.id,
      subject: `KitabOS order ${order.number} — refund recorded (mock, not sent)`,
      body: `Order ${order.number} was refunded by the admin${reason ? `: ${reason}` : ''}. Library access for its book(s) was removed.`,
    });
    store.save();
    res.json({ order: publicOrder(order, { withUser: true }), alreadyRefunded: false });
  });

  // --- admin coupons CRUD ---
  const parseCoupon = (body, existing = null) => {
    const code = String(body.code ?? existing?.code ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)) return { error: 'code must be 2-40 chars: A-Z 0-9 - _' };
    const type = body.type ?? existing?.type;
    if (!['percent', 'fixed'].includes(type)) return { error: 'type must be percent or fixed' };
    const value = body.value ?? existing?.value;
    if (!Number.isInteger(value) || value <= 0) return { error: 'value must be a positive integer' };
    if (type === 'percent' && value > 100) return { error: 'percent value must be 1-100' };
    let expiresAt = body.expiresAt !== undefined ? body.expiresAt : existing?.expiresAt ?? null;
    if (expiresAt) {
      const d = new Date(expiresAt);
      if (Number.isNaN(d.getTime())) return { error: 'expiresAt must be a valid date or null' };
      expiresAt = d.toISOString();
    } else expiresAt = null;
    let maxUses = body.maxUses !== undefined ? body.maxUses : existing?.maxUses ?? null;
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses <= 0)) {
      return { error: 'maxUses must be a positive integer or null' };
    }
    const active = body.active !== undefined ? Boolean(body.active) : existing?.active ?? true;
    return { fields: { code, type, value, expiresAt, maxUses, active } };
  };

  app.get('/api/admin/coupons', requireAdmin, (req, res) =>
    res.json({ coupons: db().coupons.map(publicCoupon) }));

  app.post('/api/admin/coupons', requireAdmin, (req, res) => {
    const { fields, error } = parseCoupon(req.body || {});
    if (error) return res.status(400).json({ error });
    if (db().coupons.some((c) => c.code === fields.code)) {
      return res.status(409).json({ error: 'coupon code already exists' });
    }
    const coupon = { id: id(), ...fields, usedCount: 0, createdAt: now(), updatedAt: now() };
    db().coupons.push(coupon);
    store.save();
    res.status(201).json({ coupon: publicCoupon(coupon) });
  });

  app.patch('/api/admin/coupons/:id', requireAdmin, (req, res) => {
    const coupon = db().coupons.find((c) => c.id === req.params.id);
    if (!coupon) return res.status(404).json({ error: 'coupon not found' });
    const { fields, error } = parseCoupon(req.body || {}, coupon);
    if (error) return res.status(400).json({ error });
    if (db().coupons.some((c) => c.id !== coupon.id && c.code === fields.code)) {
      return res.status(409).json({ error: 'coupon code already exists' });
    }
    Object.assign(coupon, fields, { updatedAt: now() });
    store.save();
    res.json({ coupon: publicCoupon(coupon) });
  });

  app.delete('/api/admin/coupons/:id', requireAdmin, (req, res) => {
    const idx = db().coupons.findIndex((c) => c.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'coupon not found' });
    if (db().orders.some((o) => o.couponId === req.params.id)) {
      return res.status(409).json({ error: 'coupon used in orders — deactivate it instead of deleting' });
    }
    db().coupons.splice(idx, 1);
    store.save();
    res.json({ ok: true });
  });

  // --- admin: mock email outbox + payment instructions setting ---
  app.get('/api/admin/email-outbox', requireAdmin, (req, res) =>
    res.json({
      connected: false,
      note: 'Mock outbox only — no email provider is connected and nothing was sent.',
      emails: [...db().emailOutbox]
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
    }));

  app.get('/api/admin/settings', requireAdmin, (req, res) =>
    res.json({ paymentInstructions: paymentInstructions(), gatewayConnected: false }));

  app.put('/api/admin/settings', requireAdmin, (req, res) => {
    const text = String(req.body?.paymentInstructions || '').trim();
    if (!text) return res.status(400).json({ error: 'paymentInstructions required' });
    if (!db().settings) db().settings = {};
    db().settings.paymentInstructions = text.slice(0, 2000);
    store.save();
    res.json({ paymentInstructions: paymentInstructions(), gatewayConnected: false });
  });
}
