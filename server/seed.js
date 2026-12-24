import fs from 'node:fs';
import path from 'node:path';
import { id, slugify } from './store.js';
import { makeSamplePdf } from './pdf.js';

// Demo-only local accounts (documented in README). Never use in production.
export const DEMO_ADMIN = { email: 'admin@kitabos.local', password: 'Admin123!' };
export const DEMO_READER = { email: 'reader@kitabos.local', password: 'Reader123!' };
export const DEMO_AUTHOR = { email: 'author@kitabos.local', password: 'Author123!' };
// Precomputed scrypt hashes of the two PUBLIC demo passwords above, so
// serverless cold starts don't pay two scrypt hashes while seeding.
// Demo accounts only — real users always get fresh random salts.
const DEMO_ADMIN_HASH = 'scrypt:kitabos-demo-admin-salt:9e7b7bb0fdda6473a4c3199dca8024cdcc8da0030eae12fe42c6ea7bf468461b8a4a6e21dca6806d17631d2f1a711bda702c4eb92f4f0554ec63c4512808ae47';
const DEMO_AUTHOR_HASH = 'scrypt:kitabos-demo-author-salt:cc7290bf804307cc57d9dccd4aaeb12bb7d7c08968b2209f7fde0273417ca97e5ecdd505b077c3795952c6dd248e3f531b4c9701a77dbde3966cc3e4adef0f0c';
const DEMO_READER_HASH = 'scrypt:kitabos-demo-reader-salt:be2753264092a771a2b828e04c538bc118d0a4b07c2b06e4af4065b1590fe36245505a3014daf8e23d83a5a497d2cab420ab8851d1d16d8f3e0832865ab305c5';

const CATEGORIES = [
  { ar: 'تطوير الذات', fr: 'Développement personnel', en: 'Self-development' },
  { ar: 'الأعمال والتسويق', fr: 'Business & marketing', en: 'Business & marketing' },
  { ar: 'التعليم والامتحانات', fr: 'Éducation & examens', en: 'Education & exams' },
  { ar: 'أنشطة وألغاز', fr: 'Activités & puzzles', en: 'Activities & puzzles' },
];

const BOOKS = [
  {
    title: { ar: 'عادة صغيرة كل يوم', fr: 'Une petite habitude chaque jour', en: 'One Small Habit a Day' },
    authorName: 'Demo Author', category: 0, language: 'ar', priceCentimes: 4900, status: 'published',
    description: { ar: 'دليل عملي لبناء عادات صغيرة تدوم.', fr: 'Un guide pratique pour créer des habitudes durables.', en: 'A practical guide to building habits that last.' },
    color: '#0f766e',
  },
  {
    title: { ar: 'التسويق بالمحتوى للمبتدئين', fr: 'Marketing de contenu pour débutants', en: 'Content Marketing for Beginners' },
    authorName: 'Demo Author', category: 1, language: 'fr', priceCentimes: 7900, status: 'published',
    description: { ar: 'كيف تجلب الزبناء بالمحتوى دون ميزانية كبيرة.', fr: 'Attirer des clients avec du contenu, sans gros budget.', en: 'Win customers with content, without a big budget.' },
    color: '#b45309',
  },
  {
    title: { ar: 'مراجعة الرياضيات للبكالوريا', fr: 'Révision maths — Bac', en: 'Maths Revision — Baccalaureate' },
    authorName: 'Demo Teacher', category: 2, language: 'ar', priceCentimes: 5900, status: 'published',
    description: { ar: 'تمارين محلولة وملخصات مركزة للامتحان.', fr: 'Exercices corrigés et résumés ciblés pour l’examen.', en: 'Worked exercises and focused summaries for the exam.' },
    color: '#1d4ed8',
  },
  {
    title: { ar: 'تحدي المتاهات الكبير', fr: 'Le grand défi des labyrinthes', en: 'The Ultimate Maze Challenge' },
    authorName: 'Abdelwahab Darifi', category: 3, language: 'en', priceCentimes: 3900, status: 'published',
    description: { ar: 'متاهات ممتعة لتدريب العقل كل يوم.', fr: 'Des labyrinthes amusants pour entraîner l’esprit.', en: 'Fun mazes to train your brain every day.' },
    color: '#7c3aed',
  },
  {
    title: { ar: 'كتاب قيد الإعداد', fr: 'Livre en préparation', en: 'Work in Progress' },
    authorName: 'Demo Author', category: 0, language: 'ar', priceCentimes: 2900, status: 'draft',
    description: { ar: 'مسودة — لا تظهر في المتجر.', fr: 'Brouillon — invisible dans la boutique.', en: 'Draft — must not appear in the storefront.' },
    color: '#6b7280',
  },
  {
    title: { ar: 'كتاب مخفي', fr: 'Livre masqué', en: 'Hidden Book' },
    authorName: 'Demo Author', category: 1, language: 'fr', priceCentimes: 2900, status: 'hidden',
    description: { ar: 'مخفي — لا يظهر في المتجر.', fr: 'Masqué — invisible dans la boutique.', en: 'Hidden — must not appear in the storefront.' },
    color: '#374151',
  },
];

// Deterministic demo IDs: on serverless staging each instance seeds its
// own ephemeral /tmp store, so demo users/books must have the SAME ids on
// every instance or a session cookie from one instance would not resolve
// on another. (Real user-created records still get random UUIDs.)
export async function seedIfEmpty(store) {
  if (store.db.users.length > 0) return false;
  const now = new Date().toISOString();
  const admin = {
    id: 'demo-admin', name: 'KitabOS Admin (demo)', email: DEMO_ADMIN.email,
    passwordHash: DEMO_ADMIN_HASH, role: 'admin', language: 'ar', status: 'active', createdAt: now,
  };
  const reader = {
    id: 'demo-reader', name: 'Demo Reader', email: DEMO_READER.email,
    passwordHash: DEMO_READER_HASH, role: 'reader', language: 'ar', status: 'active', createdAt: now,
  };
  const author = {
    id: 'demo-author', name: 'Demo Author', email: DEMO_AUTHOR.email,
    passwordHash: DEMO_AUTHOR_HASH, role: 'author', language: 'ar', status: 'active', createdAt: now,
  };
  // Seeded buyer for the demo paid order only — login disabled (no password).
  const buyer = {
    id: 'demo-buyer', name: 'Demo Buyer (seed)', email: 'buyer@kitabos.local',
    passwordHash: 'disabled:demo-buyer-no-login', role: 'reader', language: 'ar',
    status: 'active', createdAt: now,
  };
  store.db.users.push(admin, reader, author, buyer);

  const cats = CATEGORIES.map((name, i) => ({
    id: `demo-cat-${i + 1}`, storeId: store.db.store.id, name, slug: slugify(name.en), createdAt: now,
  }));
  store.db.categories.push(...cats);

  const seededBooks = [];
  for (const [i, b] of BOOKS.entries()) {
    const bookId = `demo-book-${i + 1}`;
    const bytes = await makeSamplePdf(b.title.en, b.authorName, 12);
    const fileName = `${bookId}.pdf`;
    fs.writeFileSync(path.join(store.privateDir, fileName), bytes);
    store.db.books.push({
      id: bookId, storeId: store.db.store.id,
      authorId: i < 2 ? author.id : admin.id, authorName: b.authorName,
      categoryId: cats[b.category].id, title: b.title, description: b.description,
      coverFile: null, coverColor: b.color, bookFile: fileName, previewPages: 3,
      priceCentimes: b.priceCentimes, currency: 'MAD', language: b.language,
      pageCount: 12, // makeSamplePdf always generates 12 pages
      status: b.status, rightsConfirmed: true,
      createdAt: now, updatedAt: now,
    });
    seededBooks.push(store.db.books[store.db.books.length - 1]);
  }
  seedDemoEntitlements(store, admin, reader, seededBooks.filter((b) => b.status === 'published'));
  seedDemoCommerce(store, admin, reader, seededBooks.filter((b) => b.status === 'published'));
  seedDemoAuthors(store, admin, author, buyer, seededBooks.filter((b) => b.status === 'published'));
  store.save();
  return true;
}

// Phase 2 demo data: the demo reader is entitled to the first two published
// demo books (manual admin grant, NOT a sale) with some progress/bookmarks,
// so the library and reader can be tested immediately after login.
export function seedDemoEntitlements(store, admin, reader, publishedBooks) {
  const now = new Date().toISOString();
  const demo = [
    { book: publishedBooks[0], lastPage: 5, bookmarks: [2, 5] },
    { book: publishedBooks[1], lastPage: 1, bookmarks: [] },
  ];
  for (const { book, lastPage, bookmarks } of demo) {
    if (!book) continue;
    if (store.db.entitlements.some((e) => e.userId === reader.id && e.bookId === book.id && !e.revokedAt)) continue;
    store.db.entitlements.push({
      id: `demo-ent-${book.id}`, userId: reader.id, bookId: book.id, source: 'admin_grant',
      grantedBy: admin.id, grantedAt: now, revokedAt: null, revokedBy: null,
    });
    if (!store.db.readingProgress.some((p) => p.userId === reader.id && p.bookId === book.id)) {
      store.db.readingProgress.push({
        id: `demo-progress-${book.id}`, userId: reader.id, bookId: book.id, lastPage, bookmarks, updatedAt: now,
      });
    }
  }
}

// Existing Phase 1 data dir upgraded to Phase 2: if the demo accounts are
// present and no entitlements exist yet, add the same demo grants once.
export function seedDemoEntitlementsIfMigrated(store) {
  if (!store.migratedPhase2 || store.db.entitlements.length > 0) return false;
  const admin = store.db.users.find((u) => u.email === DEMO_ADMIN.email);
  const reader = store.db.users.find((u) => u.email === DEMO_READER.email);
  if (!admin || !reader) return false;
  seedDemoEntitlements(store, admin, reader, store.db.books.filter((b) => b.status === 'published'));
  store.save();
  return true;
}

// Phase 3 demo data: two coupons + one pending manual/mock order for the
// demo reader (third published book, NOT owned — library stays at the 2
// Phase 2 grants) so the admin orders panel is testable immediately.
// No paid demo order is seeded: access must come from an admin confirming
// payment, which Waha can do himself on this pending order.
export function seedDemoCommerce(store, admin, reader, publishedBooks) {
  const now = new Date().toISOString();
  if (!store.db.coupons.some((c) => c.code === 'WELCOME10')) {
    store.db.coupons.push({
      id: 'demo-coupon-welcome10', code: 'WELCOME10', type: 'percent', value: 10,
      expiresAt: '2027-12-31T23:59:59.000Z', maxUses: 100, usedCount: 0,
      active: true, createdAt: now, updatedAt: now,
    });
  }
  if (!store.db.coupons.some((c) => c.code === 'FIXED20')) {
    store.db.coupons.push({
      id: 'demo-coupon-fixed20', code: 'FIXED20', type: 'fixed', value: 2000,
      expiresAt: null, maxUses: null, usedCount: 0,
      active: true, createdAt: now, updatedAt: now,
    });
  }
  const book = publishedBooks[2];
  if (book && reader && !store.db.orders.some((o) => o.userId === reader.id)) {
    store.db.orders.push({
      id: 'demo-order-pending', number: `KB-${1001 + store.db.orders.length}`, userId: reader.id,
      items: [{ bookId: book.id, title: book.title, authorName: book.authorName, priceCentimes: book.priceCentimes }],
      subtotalCentimes: book.priceCentimes, discountCentimes: 0,
      totalCentimes: book.priceCentimes, currency: 'MAD',
      couponId: null, couponCode: null, status: 'pending_payment',
      paymentMethod: 'manual_mock',
      paymentReference: 'DEMO-REF-001', paymentNote: 'Demo pending order — confirm it in the admin panel to unlock the book.',
      paymentSubmittedAt: now, createdAt: now, paidAt: null, paidBy: null,
      cancelledAt: null, cancelledBy: null,
      refundedAt: null, refundedBy: null, refundReason: null,
      history: [{ status: 'pending_payment', at: now, by: reader.id, note: 'demo order seeded (manual/mock payment)' }],
    });
    store.db.emailOutbox.push({
      id: 'demo-email-order-created', toUserId: reader.id, toEmail: reader.email, type: 'order_created',
      subject: 'KitabOS demo order — payment instructions (mock, not sent)',
      body: 'Seeded demo pending order. Mock outbox only: no email provider is connected and nothing was sent.',
      orderId: store.db.orders[store.db.orders.length - 1].id,
      status: 'not_connected', createdAt: now,
    });
  }
}

// Existing Phase 2 data dir upgraded to Phase 3: seed demo coupons/order once.
export function seedDemoCommerceIfMigrated(store) {
  if (!store.migratedPhase3) return false;
  const admin = store.db.users.find((u) => u.email === DEMO_ADMIN.email);
  const reader = store.db.users.find((u) => u.email === DEMO_READER.email);
  if (!reader) return false;
  seedDemoCommerce(store, admin, reader, store.db.books.filter((b) => b.status === 'published'));
  store.save();
  return true;
}

// Phase 4 demo data: demo author profile owning the first two published demo
// books, one PAID demo order from the seeded demo buyer (habit 4900 +
// marketing 7900 = 12800, no coupon), earnings ledger at 15% commission
// (735 + 1185 = 1920; author earns 4165 + 6715 = 10880), and one mock payout
// of 5000 already paid_mock — balance 5880 centimes (58.80 DH), above the
// 5000 payout minimum so Waha can request a mock payout immediately.
// All mock/demo: no real money. Demo reader + pending order stay untouched.
export function seedDemoAuthors(store, admin, author, buyer, publishedBooks) {
  const db = store.db;
  const now = new Date().toISOString();
  if (!db.authorProfiles.some((p) => p.userId === author.id)) {
    db.authorProfiles.push({
      id: 'demo-author-profile', userId: author.id, penName: 'Demo Author',
      bio: 'Demo author account (public test-only) for the Phase 4 author dashboard.',
      payoutNote: 'Mock payouts only — no bank details stored.',
      commissionPercent: null, createdAt: now, updatedAt: now,
    });
  }
  const [habit, marketing] = publishedBooks;
  if (!habit || !marketing || db.orders.some((o) => o.id === 'demo-order-paid')) return;
  const items = [habit, marketing].map((b) => ({
    bookId: b.id, title: b.title, authorName: b.authorName, authorId: author.id,
    priceCentimes: b.priceCentimes,
  }));
  const subtotal = items.reduce((sum, i) => sum + i.priceCentimes, 0);
  const order = {
    id: 'demo-order-paid', number: `KB-${1001 + db.orders.length}`, userId: buyer.id,
    items, subtotalCentimes: subtotal, discountCentimes: 0, totalCentimes: subtotal,
    currency: 'MAD', couponId: null, couponCode: null, status: 'paid',
    paymentMethod: 'manual_mock', paymentReference: 'DEMO-REF-PAID',
    paymentNote: 'Seeded paid demo order (manual/mock) generating demo author earnings.',
    paymentSubmittedAt: now, createdAt: now, paidAt: now, paidBy: admin.id,
    cancelledAt: null, cancelledBy: null,
    refundedAt: null, refundedBy: null, refundReason: null,
    history: [
      { status: 'pending_payment', at: now, by: buyer.id, note: 'demo order seeded (manual/mock payment)' },
      { status: 'paid', at: now, by: admin.id, note: 'manual payment confirmed by admin (seed)' },
    ],
  };
  db.orders.push(order);
  for (const item of items) {
    db.entitlements.push({
      id: `demo-ent-paid-${item.bookId}`, userId: buyer.id, bookId: item.bookId,
      source: 'order', orderId: order.id, grantedBy: admin.id, grantedAt: now,
      revokedAt: null, revokedBy: null,
    });
    const commissionCentimes = Math.round((item.priceCentimes * 15) / 100);
    db.earningsLedger.push({
      id: `demo-ledger-${item.bookId}`, orderId: order.id, orderNumber: order.number,
      bookId: item.bookId, authorId: author.id, type: 'sale',
      grossCentimes: item.priceCentimes, discountShareCentimes: 0,
      netCentimes: item.priceCentimes, commissionPercent: 15, commissionCentimes,
      earningCentimes: item.priceCentimes - commissionCentimes,
      currency: 'MAD', createdAt: now,
    });
  }
  if (!db.payouts.some((p) => p.id === 'demo-payout-1')) {
    db.payouts.push({
      id: 'demo-payout-1', authorId: author.id, amountCentimes: 5000, currency: 'MAD',
      status: 'paid_mock', mock: true, note: 'Seeded demo mock payout — no real money moved.',
      createdAt: now, paidAt: now, paidBy: admin.id, reference: 'MOCK-DEMO-001',
      rejectedAt: null, rejectedBy: null, rejectReason: null,
    });
  }
}

// Existing Phase 3 data dir upgraded to Phase 4: create the demo author /
// buyer, hand the first two published demo books to the demo author, and
// seed the paid demo order + earnings + mock payout once.
export function seedDemoAuthorsIfMigrated(store) {
  if (!store.migratedPhase4) return false;
  const db = store.db;
  const admin = db.users.find((u) => u.email === DEMO_ADMIN.email);
  if (!admin) return false;
  const now = new Date().toISOString();
  let author = db.users.find((u) => u.email === DEMO_AUTHOR.email);
  if (!author) {
    author = {
      id: 'demo-author', name: 'Demo Author', email: DEMO_AUTHOR.email,
      passwordHash: DEMO_AUTHOR_HASH, role: 'author', language: 'ar', status: 'active', createdAt: now,
    };
    db.users.push(author);
  }
  let buyer = db.users.find((u) => u.id === 'demo-buyer');
  if (!buyer) {
    buyer = {
      id: 'demo-buyer', name: 'Demo Buyer (seed)', email: 'buyer@kitabos.local',
      passwordHash: 'disabled:demo-buyer-no-login', role: 'reader', language: 'ar',
      status: 'active', createdAt: now,
    };
    db.users.push(buyer);
  }
  const published = db.books.filter((b) => b.status === 'published');
  for (const book of published.slice(0, 2)) {
    if (book.authorId === admin.id && book.authorName === 'Demo Author') book.authorId = author.id;
  }
  seedDemoAuthors(store, admin, author, buyer, published);
  store.save();
  return true;
}
