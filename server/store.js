// Local JSON file data store — DEMO mode only (Phase 5A).
// Used when MONGODB_URI is not set: local dev + free staging demo.
// Data is ephemeral on staging (/tmp) and demo accounts are seeded.
// When MONGODB_URI is set, server/mongo-store.js (Atlas) is used instead
// and NO demo data is seeded. Shapes mirror docs/PHASE0_PLAN.md §6.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const id = () => crypto.randomUUID();

export function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || id().slice(0, 8);
}

export class JsonStore {
  constructor(dataDir) {
    this.kind = 'json-ephemeral';
    this.error = null;
    this.dataDir = dataDir;
    this.privateDir = path.join(dataDir, 'private', 'books');
    this.coverDir = path.join(dataDir, 'covers');
    fs.mkdirSync(this.privateDir, { recursive: true });
    fs.mkdirSync(this.coverDir, { recursive: true });
    this.file = path.join(dataDir, 'db.json');
    if (fs.existsSync(this.file)) {
      this.db = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      // Phase 2 migration: older (Phase 1) data files have no
      // entitlements / readingProgress collections yet.
      this.migratedPhase2 = !Array.isArray(this.db.entitlements) || !Array.isArray(this.db.readingProgress);
      if (!Array.isArray(this.db.entitlements)) this.db.entitlements = [];
      if (!Array.isArray(this.db.readingProgress)) this.db.readingProgress = [];
      // Phase 3 migration: cart / orders / coupons / mock email outbox.
      this.migratedPhase3 = !Array.isArray(this.db.orders) || !Array.isArray(this.db.coupons);
      if (!Array.isArray(this.db.cartItems)) this.db.cartItems = [];
      if (!Array.isArray(this.db.orders)) this.db.orders = [];
      if (!Array.isArray(this.db.coupons)) this.db.coupons = [];
      if (!Array.isArray(this.db.emailOutbox)) this.db.emailOutbox = [];
      if (!this.db.settings) this.db.settings = { paymentInstructions: '' };
      // Phase 4 migration: author applications/profiles, earnings ledger,
      // mock payouts, commission settings (default 15%, payout min 50 DH).
      this.migratedPhase4 = !Array.isArray(this.db.authorApplications)
        || !Array.isArray(this.db.earningsLedger);
      if (!Array.isArray(this.db.authorApplications)) this.db.authorApplications = [];
      if (!Array.isArray(this.db.authorProfiles)) this.db.authorProfiles = [];
      if (!Array.isArray(this.db.earningsLedger)) this.db.earningsLedger = [];
      if (!Array.isArray(this.db.payouts)) this.db.payouts = [];
      if (this.db.settings.commissionPercent === undefined) this.db.settings.commissionPercent = 15;
      if (this.db.settings.payoutMinCentimes === undefined) this.db.settings.payoutMinCentimes = 5000;
      if (this.migratedPhase2 || this.migratedPhase3 || this.migratedPhase4) this.save();
    } else {
      this.migratedPhase2 = false;
      this.migratedPhase3 = false;
      this.migratedPhase4 = false;
      this.db = {
        store: { id: 'store-main', name: 'KitabOS', slug: 'kitabos', plan: 'local', commissionRate: 0.15 },
        users: [],
        categories: [],
        books: [],
        entitlements: [],
        readingProgress: [],
        cartItems: [],
        orders: [],
        coupons: [],
        emailOutbox: [],
        authorApplications: [],
        authorProfiles: [],
        earningsLedger: [],
        payouts: [],
        settings: { paymentInstructions: '', commissionPercent: 15, payoutMinCentimes: 5000 },
      };
      this.save();
    }
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2));
    fs.renameSync(tmp, this.file);
  }

  async flush() { /* JSON save() is synchronous — nothing pending */ }

  async reloadIfStale() { /* single-process demo store */ }

  // Admin backup export — same shape as MongoStore.exportAll().
  async exportAll() {
    const { store, settings, ...collections } = this.db;
    return {
      app: 'KitabOS', exportedAt: new Date().toISOString(),
      store: 'json-ephemeral', database: null,
      note: 'DEMO data export. PDF/cover files are NOT included (Phase 5B storage).',
      collections: { ...JSON.parse(JSON.stringify(collections)), meta: { store, settings } },
    };
  }
}
