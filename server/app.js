import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonStore, id, slugify } from './store.js';
import { MongoStore } from './mongo-store.js';
import { hashPassword, verifyPassword, signSession, verifySession, parseCookies, publicUser } from './auth.js';
import { isPdf, isPng, isJpeg, pdfPageCount, makePreview } from './pdf.js';
import { seedIfEmpty, seedDemoEntitlementsIfMigrated, seedDemoCommerceIfMigrated, seedDemoAuthorsIfMigrated } from './seed.js';
import { registerAuthors } from './authors.js';
import { registerCommerce } from './commerce.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LANGS = ['ar', 'fr', 'en'];
const STATUSES = ['draft', 'published', 'hidden'];
const MAX_PDF = 20 * 1024 * 1024;
const MAX_COVER = 2 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF, files: 2 },
});

// Phase 5A store selection:
// - MONGODB_URI set  -> MongoDB Atlas persistence, NO demo seed. If Atlas
//   is unreachable the app runs DEGRADED: /api/health is 503 not-ok and
//   every other /api route is 503. It never silently falls back to the
//   ephemeral demo store and pretends data is persistent.
// - MONGODB_URI unset -> demo mode: ephemeral JSON store + demo seed,
//   honestly labelled in health + UI banner.
export async function createApp({
  dataDir,
  mongoUri = process.env.MONGODB_URI || '',
  adminEmail = (process.env.ADMIN_EMAIL || '').toLowerCase().trim(),
  mongoClientFactory, // tests inject a fake Mongo client
} = {}) {
  let store;
  let dbError = null;
  if (mongoUri) {
    store = new MongoStore({ uri: mongoUri, dataDir, clientFactory: mongoClientFactory });
    try {
      await store.init();
    } catch (err) {
      dbError = err;
      store.error = err;
      // Empty shape so route closures never crash; degraded middleware
      // blocks every API route except health while dbError is set.
      store.db = {
        store: { id: 'store-main', name: 'KitabOS' }, settings: {},
        users: [], categories: [], books: [], entitlements: [], readingProgress: [],
        cartItems: [], orders: [], coupons: [], emailOutbox: [],
        authorApplications: [], authorProfiles: [], earningsLedger: [], payouts: [],
      };
    }
  } else {
    store = new JsonStore(dataDir);
    await seedIfEmpty(store);
    seedDemoEntitlementsIfMigrated(store);
    seedDemoCommerceIfMigrated(store);
    seedDemoAuthorsIfMigrated(store);
  }
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Mongo mode: reload stale instance copies before API reads, and flush
  // write-through persistence before any mutating JSON response is sent —
  // a success response means Atlas has the write. A failed write answers
  // 500 honestly instead of pretending the change was saved.
  app.use('/api', async (req, res, next) => {
    if (dbError && req.path !== '/health') {
      return res.status(503).json({
        error: 'database unavailable — MongoDB Atlas connection failed; no data was saved',
      });
    }
    if (store.kind === 'mongodb' && !dbError) {
      await store.reloadIfStale();
      if (req.method !== 'GET') {
        const originalJson = res.json.bind(res);
        let flushed = false;
        res.json = (body) => {
          if (flushed) return originalJson(body);
          flushed = true;
          store.flush()
            .then(() => originalJson(body))
            .catch(() => {
              if (!res.headersSent) {
                res.status(500);
                originalJson({ error: 'database write failed — change was NOT saved, try again' });
              }
            });
          return res;
        };
      }
    }
    next();
  });

  // --- auth helpers ---
  const currentUser = (req) => {
    const uid = verifySession(parseCookies(req).kitabos_session);
    return uid ? store.db.users.find((u) => u.id === uid && u.status === 'active') || null : null;
  };
  const requireAuth = (req, res, next) => {
    req.user = currentUser(req);
    if (!req.user) return res.status(401).json({ error: 'login required' });
    next();
  };
  const requireAdmin = (req, res, next) => {
    req.user = currentUser(req);
    if (!req.user) return res.status(401).json({ error: 'login required' });
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'admin only' });
    next();
  };
  // Secure cookie on HTTPS (Vercel staging) / when KITABOS_STAGING=1;
  // plain local http keeps working without it. SameSite=Lax is safe
  // because staging serves frontend + API from one origin.
  const cookieAttrs = (req) => {
    const https = req?.secure || req?.headers?.['x-forwarded-proto'] === 'https'
      || process.env.KITABOS_STAGING === '1';
    return `HttpOnly; Path=/; SameSite=Lax${https ? '; Secure' : ''}`;
  };
  const setSession = (res, userId, req) =>
    res.setHeader('Set-Cookie', `kitabos_session=${signSession(userId)}; ${cookieAttrs(req)}; Max-Age=${7 * 24 * 3600}`);

  // simple login rate limit: 10 failures / 10 min per email+ip
  const failures = new Map();
  const rateLimited = (key) => {
    const rec = failures.get(key);
    return rec && rec.count >= 10 && Date.now() - rec.first < 10 * 60 * 1000;
  };
  const noteFailure = (key) => {
    const rec = failures.get(key);
    if (!rec || Date.now() - rec.first > 10 * 60 * 1000) failures.set(key, { count: 1, first: Date.now() });
    else rec.count += 1;
  };

  // --- Phase 2: entitlements + reading progress ---
  const activeEntitlement = (userId, bookId) =>
    store.db.entitlements.find((e) => e.userId === userId && e.bookId === bookId && !e.revokedAt) || null;
  const canRead = (user, book) =>
    Boolean(user && book && (user.role === 'admin'
      || (user.role === 'author' && book.authorId === user.id) // authors read own books
      || activeEntitlement(user.id, book.id)));
  const progressOf = (userId, book) => {
    const p = store.db.readingProgress.find((r) => r.userId === userId && r.bookId === book.id);
    const lastPage = p?.lastPage || 1;
    return {
      lastPage,
      bookmarks: p?.bookmarks || [],
      percent: book.pageCount ? Math.round((lastPage / book.pageCount) * 100) : 0,
      updatedAt: p?.updatedAt || null,
    };
  };
  const saveProgress = (userId, book, { lastPage, bookmarks }) => {
    let p = store.db.readingProgress.find((r) => r.userId === userId && r.bookId === book.id);
    if (!p) {
      p = { id: id(), userId, bookId: book.id, lastPage: 1, bookmarks: [], updatedAt: null };
      store.db.readingProgress.push(p);
    }
    if (lastPage !== undefined) p.lastPage = lastPage;
    if (bookmarks !== undefined) p.bookmarks = bookmarks;
    p.updatedAt = new Date().toISOString();
    store.save();
    return progressOf(userId, book);
  };
  const validPage = (book, page) => Number.isInteger(page) && page >= 1 && page <= book.pageCount;

  const publicBook = (b, user = null) => ({
    id: b.id, title: b.title, description: b.description, authorName: b.authorName, authorId: b.authorId,
    reviewState: b.reviewState || null,
    categoryId: b.categoryId, language: b.language, priceCentimes: b.priceCentimes,
    currency: b.currency, pageCount: b.pageCount, previewPages: b.previewPages,
    status: b.status, hasCover: Boolean(b.coverFile), coverColor: b.coverColor || '#0f766e',
    entitled: canRead(user, b),
    inCart: Boolean(user && (store.db.cartItems || []).some((c) => c.userId === user.id && c.bookId === b.id)),
    pendingOrder: Boolean(user && (store.db.orders || []).some((o) => o.userId === user.id
      && o.status === 'pending_payment' && o.items.some((i) => i.bookId === b.id))),
    createdAt: b.createdAt,
  });

  app.get('/api/health', async (req, res) => {
    const base = {
      app: 'KitabOS', phase: 5, phaseLabel: '5A database',
      staging: process.env.KITABOS_STAGING === '1',
      payments: 'manual/mock only — no gateway connected', gatewayConnected: false,
      files: 'PDF/cover files on local/ephemeral disk until Phase 5B — metadata persists, files do not yet',
    };
    if (store.kind === 'mongodb') {
      let pingOk = false;
      if (!dbError) {
        try { pingOk = await store.ping(); } catch (err) { store.error = err; }
      }
      const ok = Boolean(pingOk && !store.error);
      return res.status(ok ? 200 : 503).json({
        ...base, ok,
        store: 'mongodb', atlasConnected: ok, database: `mongodb-atlas (${store.dbName})`,
        demoSeed: false,
        ...(ok ? {} : { error: 'MongoDB Atlas unreachable — check MONGODB_URI / network access; data is NOT being saved to ephemeral storage' }),
      });
    }
    return res.json({
      ...base, ok: true,
      store: 'json-ephemeral', atlasConnected: false,
      database: 'local-json demo store (MongoDB Atlas NOT connected — set MONGODB_URI, see docs/ATLAS_SETUP.md)',
      demoSeed: true,
      storage: process.env.KITABOS_STAGING === '1'
        ? 'ephemeral /tmp JSON + PDFs — resets on cold start/redeploy, demo only'
        : 'local data/ JSON + PDFs',
    });
  });

  // Phase 5A backup: admin-only JSON export of all collections
  // (Atlas free M0 has no automatic backups). No file contents.
  app.get('/api/admin/export', requireAdmin, async (req, res) => {
    try {
      const data = await store.exportAll();
      res.setHeader('Content-Disposition',
        `attachment; filename="kitabos-backup-${new Date().toISOString().slice(0, 10)}.json"`);
      res.json(data);
    } catch {
      res.status(500).json({ error: 'export failed — database unreachable' });
    }
  });

  // --- auth routes ---
  app.post('/api/auth/register', (req, res) => {
    const { name, email, password, language } = req.body || {};
    if (!name?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '') || String(password || '').length < 8) {
      return res.status(400).json({ error: 'name, valid email and password (8+ chars) required' });
    }
    const cleanEmail = email.toLowerCase().trim();
    if (store.db.users.some((u) => u.email === cleanEmail)) {
      return res.status(409).json({ error: 'email already registered' });
    }
    // Phase 5A admin bootstrap (Mongo mode, no demo admin seeded): the
    // ADMIN_EMAIL account becomes admin — but only while no admin exists
    // yet, so the env var can never mint extra admins later. Waha must
    // register this email himself immediately after setting it.
    const bootstrapAdmin = store.kind === 'mongodb' && adminEmail
      && cleanEmail === adminEmail
      && !store.db.users.some((u) => u.role === 'admin');
    const user = {
      id: id(), name: name.trim(), email: cleanEmail, passwordHash: hashPassword(password),
      role: bootstrapAdmin ? 'admin' : 'reader',
      language: LANGS.includes(language) ? language : 'ar',
      status: 'active', createdAt: new Date().toISOString(),
    };
    store.db.users.push(user);
    store.save();
    setSession(res, user.id, req);
    res.status(201).json({ user: publicUser(user) });
  });

  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    const cleanEmail = String(email || '').toLowerCase().trim();
    const key = `${req.ip}:${cleanEmail}`;
    if (rateLimited(key)) return res.status(429).json({ error: 'too many attempts, try later' });
    const user = store.db.users.find((u) => u.email === cleanEmail && u.status === 'active');
    if (!user || !verifyPassword(String(password || ''), user.passwordHash)) {
      noteFailure(key);
      return res.status(401).json({ error: 'wrong email or password' });
    }
    failures.delete(key);
    setSession(res, user.id, req);
    res.json({ user: publicUser(user) });
  });

  app.post('/api/auth/logout', (req, res) => {
    res.setHeader('Set-Cookie', `kitabos_session=; ${cookieAttrs(req)}; Max-Age=0`);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => res.json({ user: publicUser(currentUser(req)) }));

  // --- public catalogue ---
  app.get('/api/categories', (req, res) => res.json({ categories: store.db.categories }));

  app.get('/api/books', (req, res) => {
    const q = String(req.query.q || '').toLowerCase().trim();
    const { category, language } = req.query;
    let books = store.db.books.filter((b) => b.status === 'published');
    if (category) books = books.filter((b) => b.categoryId === category);
    if (language) books = books.filter((b) => b.language === language);
    if (q) {
      books = books.filter((b) =>
        [...Object.values(b.title), ...Object.values(b.description), b.authorName]
          .join(' ').toLowerCase().includes(q));
    }
    const user = currentUser(req);
    res.json({ books: books.map((b) => publicBook(b, user)) });
  });

  const findBook = (req) => store.db.books.find((b) => b.id === req.params.id);

  app.get('/api/books/:id', (req, res) => {
    const book = findBook(req);
    const user = currentUser(req);
    if (!book || (book.status !== 'published' && !canRead(user, book))) {
      return res.status(404).json({ error: 'book not found' });
    }
    res.json({
      book: publicBook(book, user),
      progress: user && canRead(user, book) ? progressOf(user.id, book) : null,
    });
  });

  app.get('/api/books/:id/cover', (req, res) => {
    const book = findBook(req);
    if (!book || (book.status !== 'published' && !canRead(currentUser(req), book)) || !book.coverFile) {
      return res.status(404).json({ error: 'no cover' });
    }
    const file = path.join(store.coverDir, path.basename(book.coverFile));
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'no cover' });
    res.type(book.coverFile.endsWith('.png') ? 'image/png' : 'image/jpeg').send(fs.readFileSync(file));
  });

  // Free preview: truncated PDF (first pages only). Full file is never public.
  app.get('/api/books/:id/preview', async (req, res) => {
    const book = findBook(req);
    const user = currentUser(req);
    if (!book || (book.status !== 'published' && !canRead(user, book))) {
      return res.status(404).json({ error: 'book not found' });
    }
    const file = path.join(store.privateDir, path.basename(book.bookFile));
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'file missing' });
    const { bytes } = await makePreview(fs.readFileSync(file), book.previewPages);
    res.type('application/pdf').setHeader('Content-Disposition', 'inline; filename="preview.pdf"').send(Buffer.from(bytes));
  });

  // --- Phase 2: library + online reader (entitled readers only) ---
  app.get('/api/library', requireAuth, (req, res) => {
    const items = store.db.entitlements
      .filter((e) => e.userId === req.user.id && !e.revokedAt)
      .map((e) => {
        const book = store.db.books.find((b) => b.id === e.bookId);
        if (!book) return null;
        return {
          book: publicBook(book, req.user),
          entitlement: { id: e.id, source: e.source, grantedAt: e.grantedAt },
          progress: progressOf(req.user.id, book),
        };
      })
      .filter(Boolean)
      .sort((a, b) => String(b.progress.updatedAt || b.entitlement.grantedAt)
        .localeCompare(String(a.progress.updatedAt || a.entitlement.grantedAt)));
    res.json({ items });
  });

  // Full PDF for the online reader: entitled reader or admin only.
  // Anonymous 401, logged-in but not entitled 403. Inline only, no download
  // button in the UI; browser-level saving/screenshots cannot be fully
  // prevented and we say so honestly in the reader.
  app.get('/api/books/:id/file', (req, res) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'login required' });
    const book = findBook(req);
    if (!book) return res.status(404).json({ error: 'book not found' });
    if (!canRead(user, book)) return res.status(403).json({ error: 'not entitled to read this book' });
    const file = path.join(store.privateDir, path.basename(book.bookFile));
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'file missing' });
    res.type('application/pdf')
      .setHeader('Content-Disposition', 'inline; filename="book.pdf"')
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('X-Content-Type-Options', 'nosniff')
      .send(fs.readFileSync(file));
  });

  const requireReadable = (req, res) => {
    const book = findBook(req);
    if (!book) { res.status(404).json({ error: 'book not found' }); return null; }
    if (!canRead(req.user, book)) {
      res.status(403).json({ error: 'not entitled to read this book' });
      return null;
    }
    return book;
  };

  app.get('/api/books/:id/progress', requireAuth, (req, res) => {
    const book = requireReadable(req, res);
    if (book) res.json({ progress: progressOf(req.user.id, book) });
  });

  app.put('/api/books/:id/progress', requireAuth, (req, res) => {
    const book = requireReadable(req, res);
    if (!book) return;
    const { lastPage, bookmarks } = req.body || {};
    if (lastPage !== undefined && !validPage(book, lastPage)) {
      return res.status(400).json({ error: `lastPage must be an integer 1-${book.pageCount}` });
    }
    let cleanBookmarks;
    if (bookmarks !== undefined) {
      if (!Array.isArray(bookmarks) || bookmarks.length > 500 || !bookmarks.every((p) => validPage(book, p))) {
        return res.status(400).json({ error: 'bookmarks must be valid page numbers' });
      }
      cleanBookmarks = [...new Set(bookmarks)].sort((a, b) => a - b);
    }
    res.json({ progress: saveProgress(req.user.id, book, { lastPage, bookmarks: cleanBookmarks }) });
  });

  app.post('/api/books/:id/bookmarks', requireAuth, (req, res) => {
    const book = requireReadable(req, res);
    if (!book) return;
    const { page } = req.body || {};
    if (!validPage(book, page)) {
      return res.status(400).json({ error: `page must be an integer 1-${book.pageCount}` });
    }
    const current = progressOf(req.user.id, book).bookmarks;
    const bookmarks = [...new Set([...current, page])].sort((a, b) => a - b);
    res.status(201).json({ progress: saveProgress(req.user.id, book, { bookmarks }) });
  });

  app.delete('/api/books/:id/bookmarks/:page', requireAuth, (req, res) => {
    const book = requireReadable(req, res);
    if (!book) return;
    const page = Number(req.params.page);
    if (!validPage(book, page)) {
      return res.status(400).json({ error: `page must be an integer 1-${book.pageCount}` });
    }
    const bookmarks = progressOf(req.user.id, book).bookmarks.filter((p) => p !== page);
    res.json({ progress: saveProgress(req.user.id, book, { bookmarks }) });
  });

  // --- admin ---
  app.get('/api/admin/stats', requireAdmin, (req, res) => {
    const by = (s) => store.db.books.filter((b) => b.status === s).length;
    res.json({
      books: store.db.books.length, published: by('published'), draft: by('draft'), hidden: by('hidden'),
      categories: store.db.categories.length, users: store.db.users.length,
      entitlements: store.db.entitlements.filter((e) => !e.revokedAt).length,
      ordersPending: (store.db.orders || []).filter((o) => o.status === 'pending_payment').length,
      ordersPaid: (store.db.orders || []).filter((o) => o.status === 'paid').length,
      revenueCentimes: (store.db.orders || [])
        .filter((o) => o.status === 'paid')
        .reduce((sum, o) => sum + o.totalCentimes, 0),
      coupons: (store.db.coupons || []).length,
      authors: store.db.users.filter((u) => u.role === 'author').length,
      authorApplicationsPending: (store.db.authorApplications || []).filter((a) => a.status === 'pending').length,
      payoutsRequested: (store.db.payouts || []).filter((p) => p.status === 'requested').length,
    });
  });

  app.post('/api/admin/categories', requireAdmin, (req, res) => {
    const name = req.body?.name || {};
    if (!name.ar?.trim() && !name.fr?.trim() && !name.en?.trim()) {
      return res.status(400).json({ error: 'category name required (ar/fr/en)' });
    }
    const cat = {
      id: id(), storeId: store.db.store.id,
      name: { ar: name.ar?.trim() || '', fr: name.fr?.trim() || '', en: name.en?.trim() || '' },
      slug: slugify(name.en || name.fr || name.ar), createdAt: new Date().toISOString(),
    };
    store.db.categories.push(cat);
    store.save();
    res.status(201).json({ category: cat });
  });

  app.patch('/api/admin/categories/:id', requireAdmin, (req, res) => {
    const cat = store.db.categories.find((c) => c.id === req.params.id);
    if (!cat) return res.status(404).json({ error: 'category not found' });
    const name = req.body?.name || {};
    for (const l of LANGS) if (typeof name[l] === 'string') cat.name[l] = name[l].trim();
    store.save();
    res.json({ category: cat });
  });

  app.delete('/api/admin/categories/:id', requireAdmin, (req, res) => {
    const idx = store.db.categories.findIndex((c) => c.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'category not found' });
    if (store.db.books.some((b) => b.categoryId === req.params.id)) {
      return res.status(409).json({ error: 'category has books, move them first' });
    }
    store.db.categories.splice(idx, 1);
    store.save();
    res.json({ ok: true });
  });

  app.get('/api/admin/books', requireAdmin, (req, res) =>
    res.json({ books: store.db.books.map(publicBook) }));

  // Shared book creation (admin + author upload). Authors always create
  // drafts and submit for review; only an admin publishes (documented
  // Phase 4 decision — rights/quality check before a book goes on sale).
  const createBookFromUpload = async (req, { authorId, authorName, forceDraft }) => {
    const f = req.body || {};
    const pdf = req.files?.pdf?.[0];
    const cover = req.files?.cover?.[0];
    if (String(f.rightsConfirmed) !== 'true') return { status: 400, error: 'rights confirmation required' };
    if (!pdf) return { status: 400, error: 'PDF file required' };
    if (!isPdf(pdf.buffer)) return { status: 400, error: 'file is not a PDF' };
    if (cover && cover.size > MAX_COVER) return { status: 400, error: 'cover too large (2 MB max)' };
    if (cover && !isPng(cover.buffer) && !isJpeg(cover.buffer)) {
      return { status: 400, error: 'cover must be PNG or JPEG' };
    }
    const priceCentimes = Number(f.priceCentimes);
    if (!Number.isInteger(priceCentimes) || priceCentimes < 0) {
      return { status: 400, error: 'priceCentimes must be a non-negative integer' };
    }
    if (!store.db.categories.some((c) => c.id === f.categoryId)) {
      return { status: 400, error: 'valid categoryId required' };
    }
    const title = { ar: (f.titleAr || '').trim(), fr: (f.titleFr || '').trim(), en: (f.titleEn || '').trim() };
    if (!title.ar && !title.fr && !title.en) return { status: 400, error: 'title required' };
    let pageCount;
    try {
      pageCount = await pdfPageCount(pdf.buffer);
    } catch {
      return { status: 400, error: 'PDF could not be read' };
    }
    const bookId = id();
    const fileName = `${bookId}.pdf`;
    fs.writeFileSync(path.join(store.privateDir, fileName), pdf.buffer);
    let coverFile = null;
    if (cover) {
      coverFile = `${bookId}${isPng(cover.buffer) ? '.png' : '.jpg'}`;
      fs.writeFileSync(path.join(store.coverDir, coverFile), cover.buffer);
    }
    const now = new Date().toISOString();
    const book = {
      id: bookId, storeId: store.db.store.id, authorId,
      authorName: (authorName || f.authorName || req.user.name).trim(), categoryId: f.categoryId,
      title,
      description: {
        ar: (f.descriptionAr || '').trim(), fr: (f.descriptionFr || '').trim(), en: (f.descriptionEn || '').trim(),
      },
      coverFile, coverColor: /^#[0-9a-f]{6}$/i.test(f.coverColor || '') ? f.coverColor : '#0f766e',
      bookFile: fileName,
      previewPages: Math.max(1, Math.min(20, parseInt(f.previewPages, 10) || 3)),
      priceCentimes, currency: 'MAD',
      language: LANGS.includes(f.language) ? f.language : 'ar',
      pageCount,
      status: forceDraft ? 'draft' : (STATUSES.includes(f.status) ? f.status : 'draft'),
      reviewState: forceDraft ? 'draft' : null,
      rightsConfirmed: true, createdAt: now, updatedAt: now,
    };
    store.db.books.push(book);
    store.save();
    return { book };
  };

  const bookUpload = upload.fields([{ name: 'pdf', maxCount: 1 }, { name: 'cover', maxCount: 1 }]);

  app.post('/api/admin/books', requireAdmin, bookUpload, async (req, res) => {
    try {
      const result = await createBookFromUpload(req, { authorId: req.user.id, forceDraft: false });
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.status(201).json({ book: publicBook(result.book) });
    } catch (err) {
      res.status(500).json({ error: `upload failed: ${err.message}` });
    }
  });

  // --- Phase 4: author books (own books only; admin publishes) ---
  const requireAuthorUser = (req, res, next) => {
    req.user = currentUser(req);
    if (!req.user) return res.status(401).json({ error: 'login required' });
    if (req.user.role !== 'author') return res.status(403).json({ error: 'author only' });
    next();
  };
  const ownBook = (req) => store.db.books.find(
    (b) => b.id === req.params.id && b.authorId === req.user.id) || null;

  app.get('/api/author/books', requireAuthorUser, (req, res) =>
    res.json({
      books: store.db.books.filter((b) => b.authorId === req.user.id)
        .map((b) => publicBook(b, req.user)),
    }));

  app.post('/api/author/books', requireAuthorUser, bookUpload, async (req, res) => {
    try {
      const profile = (store.db.authorProfiles || []).find((p) => p.userId === req.user.id);
      const result = await createBookFromUpload(req, {
        authorId: req.user.id, authorName: profile?.penName || req.user.name, forceDraft: true,
      });
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.status(201).json({ book: publicBook(result.book, req.user) });
    } catch (err) {
      res.status(500).json({ error: `upload failed: ${err.message}` });
    }
  });

  app.patch('/api/author/books/:id', requireAuthorUser, (req, res) => {
    const book = ownBook(req);
    if (!book) return res.status(404).json({ error: 'book not found' });
    const f = req.body || {};
    if (f.status !== undefined && f.status !== book.status) {
      // Authors may hide/unhide their own published book and return a draft
      // to draft, but publishing is admin-only (review gate).
      const allowed = (book.status === 'published' && f.status === 'hidden')
        || (book.status === 'hidden' && f.status === 'draft');
      if (!allowed) {
        return res.status(403).json({ error: 'publishing is admin-only: submit the book for review' });
      }
      book.status = f.status;
      if (f.status === 'draft') book.reviewState = 'draft';
    }
    if (f.priceCentimes !== undefined) {
      if (!Number.isInteger(f.priceCentimes) || f.priceCentimes < 0) {
        return res.status(400).json({ error: 'priceCentimes must be a non-negative integer' });
      }
      book.priceCentimes = f.priceCentimes; // future orders only; snapshots keep old price
    }
    if (f.categoryId !== undefined) {
      if (!store.db.categories.some((c) => c.id === f.categoryId)) {
        return res.status(400).json({ error: 'valid categoryId required' });
      }
      book.categoryId = f.categoryId;
    }
    if (f.title) for (const l of LANGS) if (typeof f.title[l] === 'string') book.title[l] = f.title[l].trim();
    if (f.description) for (const l of LANGS) if (typeof f.description[l] === 'string') book.description[l] = f.description[l].trim();
    if (LANGS.includes(f.language)) book.language = f.language;
    book.updatedAt = new Date().toISOString();
    store.save();
    res.json({ book: publicBook(book, req.user) });
  });

  app.post('/api/author/books/:id/submit', requireAuthorUser, (req, res) => {
    const book = ownBook(req);
    if (!book) return res.status(404).json({ error: 'book not found' });
    if (book.status !== 'draft') {
      return res.status(409).json({ error: `only a draft can be submitted (book is ${book.status})` });
    }
    book.reviewState = 'in_review';
    book.submittedAt = new Date().toISOString();
    book.updatedAt = book.submittedAt;
    store.save();
    res.json({ book: publicBook(book, req.user) });
  });

  app.delete('/api/author/books/:id', requireAuthorUser, (req, res) => {
    const book = ownBook(req);
    if (!book) return res.status(404).json({ error: 'book not found' });
    if (book.status !== 'draft') {
      return res.status(409).json({ error: 'only a draft book can be deleted by its author' });
    }
    store.db.books = store.db.books.filter((b) => b.id !== book.id);
    for (const [dir, name] of [[store.privateDir, book.bookFile], [store.coverDir, book.coverFile]]) {
      if (name) fs.rmSync(path.join(dir, path.basename(name)), { force: true });
    }
    store.save();
    res.json({ ok: true });
  });

  app.patch('/api/admin/books/:id', requireAdmin, (req, res) => {
    const book = findBook(req);
    if (!book) return res.status(404).json({ error: 'book not found' });
    const f = req.body || {};
    if (f.status !== undefined) {
      if (!STATUSES.includes(f.status)) return res.status(400).json({ error: 'invalid status' });
      book.status = f.status;
      if (f.status === 'published') book.reviewState = 'approved';
      if (f.status === 'draft') book.reviewState = book.authorId === req.user.id ? null : 'draft';
    }
    if (f.priceCentimes !== undefined) {
      if (!Number.isInteger(f.priceCentimes) || f.priceCentimes < 0) {
        return res.status(400).json({ error: 'priceCentimes must be a non-negative integer' });
      }
      book.priceCentimes = f.priceCentimes;
    }
    if (f.categoryId !== undefined) {
      if (!store.db.categories.some((c) => c.id === f.categoryId)) {
        return res.status(400).json({ error: 'valid categoryId required' });
      }
      book.categoryId = f.categoryId;
    }
    if (f.title) for (const l of LANGS) if (typeof f.title[l] === 'string') book.title[l] = f.title[l].trim();
    if (f.description) for (const l of LANGS) if (typeof f.description[l] === 'string') book.description[l] = f.description[l].trim();
    if (typeof f.authorName === 'string') book.authorName = f.authorName.trim();
    if (LANGS.includes(f.language)) book.language = f.language;
    book.updatedAt = new Date().toISOString();
    store.save();
    res.json({ book: publicBook(book) });
  });

  app.delete('/api/admin/books/:id', requireAdmin, (req, res) => {
    const idx = store.db.books.findIndex((b) => b.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'book not found' });
    const [book] = store.db.books.splice(idx, 1);
    store.db.entitlements = store.db.entitlements.filter((e) => e.bookId !== book.id);
    store.db.readingProgress = store.db.readingProgress.filter((p) => p.bookId !== book.id);
    store.db.cartItems = (store.db.cartItems || []).filter((c) => c.bookId !== book.id);
    // Orders keep their item snapshots even if the book is later deleted.
    for (const [dir, name] of [[store.privateDir, book.bookFile], [store.coverDir, book.coverFile]]) {
      if (name) fs.rmSync(path.join(dir, path.basename(name)), { force: true });
    }
    store.save();
    res.json({ ok: true });
  });

  // --- Phase 2 admin: manual entitlement grant/revoke ---
  // Manual/test grants only (source: admin_grant) so reading can be tested
  // before payments exist in Phase 3. A grant is NOT a sale.
  app.get('/api/admin/users', requireAdmin, (req, res) =>
    res.json({
      users: store.db.users.map((u) => ({
        id: u.id, name: u.name, email: u.email, role: u.role, status: u.status,
      })),
    }));

  const publicEntitlement = (e) => {
    const user = store.db.users.find((u) => u.id === e.userId);
    const book = store.db.books.find((b) => b.id === e.bookId);
    return {
      id: e.id, userId: e.userId, bookId: e.bookId, source: e.source,
      grantedBy: e.grantedBy, grantedAt: e.grantedAt,
      revokedAt: e.revokedAt, revokedBy: e.revokedBy,
      user: user ? { id: user.id, name: user.name, email: user.email, role: user.role } : null,
      book: book ? publicBook(book) : null,
    };
  };

  app.get('/api/admin/entitlements', requireAdmin, (req, res) =>
    res.json({
      entitlements: [...store.db.entitlements]
        .sort((a, b) => String(b.grantedAt).localeCompare(String(a.grantedAt)))
        .map(publicEntitlement),
    }));

  app.post('/api/admin/entitlements', requireAdmin, (req, res) => {
    const { userId, bookId } = req.body || {};
    const user = store.db.users.find((u) => u.id === userId && u.status === 'active');
    if (!user) return res.status(400).json({ error: 'valid userId required' });
    if (user.role === 'admin') return res.status(400).json({ error: 'admins can already read every book' });
    const book = store.db.books.find((b) => b.id === bookId);
    if (!book) return res.status(400).json({ error: 'valid bookId required' });
    if (book.status !== 'published') {
      return res.status(400).json({ error: 'only published books can be granted' });
    }
    if (activeEntitlement(user.id, book.id)) {
      return res.status(409).json({ error: 'reader already entitled to this book' });
    }
    const entitlement = {
      id: id(), userId: user.id, bookId: book.id, source: 'admin_grant',
      grantedBy: req.user.id, grantedAt: new Date().toISOString(),
      revokedAt: null, revokedBy: null,
    };
    store.db.entitlements.push(entitlement);
    store.save();
    res.status(201).json({ entitlement: publicEntitlement(entitlement) });
  });

  app.delete('/api/admin/entitlements/:id', requireAdmin, (req, res) => {
    const entitlement = store.db.entitlements.find((e) => e.id === req.params.id);
    if (!entitlement) return res.status(404).json({ error: 'entitlement not found' });
    if (!entitlement.revokedAt) {
      entitlement.revokedAt = new Date().toISOString();
      entitlement.revokedBy = req.user.id;
      store.save();
    }
    res.json({ entitlement: publicEntitlement(entitlement) });
  });

  // Full private PDF, admin route (unchanged from Phase 1). Entitled readers
  // use GET /api/books/:id/file instead.
  app.get('/api/admin/books/:id/file', requireAdmin, (req, res) => {
    const book = findBook(req);
    if (!book) return res.status(404).json({ error: 'book not found' });
    const file = path.join(store.privateDir, path.basename(book.bookFile));
    if (!fs.existsSync(file)) return res.status(404).json({ error: 'file missing' });
    res.type('application/pdf').send(fs.readFileSync(file));
  });

  // --- Phase 3: cart / orders / coupons / manual-mock payment ---
  registerCommerce(app, { store, requireAuth, requireAdmin, publicBook, activeEntitlement });
  registerAuthors(app, { store, requireAuth, requireAdmin, publicBook });

  app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

  // PDF.js standard fonts + CMaps (needed to render PDFs that use
  // non-embedded standard fonts with correct spacing).
  const pdfjsDir = path.join(__dirname, '..', 'node_modules', 'pdfjs-dist');
  app.use('/pdfjs/standard_fonts', express.static(path.join(pdfjsDir, 'standard_fonts')));
  app.use('/pdfjs/cmaps', express.static(path.join(pdfjsDir, 'cmaps')));

  // Serve built frontend when present (production build smoke / local run).
  const dist = path.join(__dirname, '..', 'client', 'dist');
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist));
    app.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  app.locals.store = store;
  return app;
}
