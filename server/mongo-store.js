// Phase 5A: MongoDB Atlas persistence adapter (official mongodb driver).
//
// Why not Mongoose: the whole Phase 1-4 app works on an in-memory `db`
// object with the exact collection shapes below + store.save() after each
// mutation. This adapter keeps that contract (least-risk change, all money /
// entitlement / ledger rules untouched) and write-through-persists every
// save() to MongoDB. app.js awaits store.flush() before finishing any API
// response, so a successful response means the write reached Atlas.
//
// Honest limits (documented in docs/PHASE5A_GATE.md):
// - Each serverless instance caches data in memory and reloads from Atlas
//   when its copy is older than RELOAD_MS. Two instances writing in the
//   same few seconds can overwrite each other's collection snapshot
//   (last writer wins per collection). Fine for launch scale; a per-
//   document repository layer is the later hardening step.
// - PDF/cover FILES are not in MongoDB — they stay on local/ephemeral disk
//   until Phase 5B (Backblaze B2). Metadata persists, files do not yet.
import fs from 'node:fs';
import path from 'node:path';

export const COLLECTIONS = [
  'users', 'categories', 'books', 'entitlements', 'readingProgress',
  'cartItems', 'orders', 'coupons', 'emailOutbox', 'authorApplications',
  'authorProfiles', 'earningsLedger', 'payouts',
];

export const DEFAULT_STORE = {
  id: 'store-main', name: 'KitabOS', slug: 'kitabos', plan: 'atlas', commissionRate: 0.15,
};
export const DEFAULT_SETTINGS = {
  paymentInstructions: '', commissionPercent: 15, payoutMinCentimes: 5000,
};

const RELOAD_MS = 5000;

// Database name from the connection string path, else 'kitabos'.
export function dbNameFromUri(uri) {
  try {
    const name = new URL(uri).pathname.replace(/^\//, '');
    return name ? decodeURIComponent(name) : 'kitabos';
  } catch {
    return 'kitabos';
  }
}

// Serverless-safe client cache: one MongoClient per URI per instance,
// reused across warm invocations (globalThis survives module reloads).
const clientCache = globalThis.__kitabosMongoClients
  || (globalThis.__kitabosMongoClients = new Map());

export async function defaultClientFactory(uri) {
  if (!clientCache.has(uri)) {
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 8000,
      maxPoolSize: 5, // Atlas free M0: 500 connections total; stay small
    });
    clientCache.set(uri, client.connect());
  }
  return clientCache.get(uri);
}

const clone = (v) => JSON.parse(JSON.stringify(v));

export class MongoStore {
  // clientFactory is injectable for tests (fake in-memory Mongo).
  constructor({ uri, dataDir, clientFactory = defaultClientFactory }) {
    this.kind = 'mongodb';
    this.uri = uri;
    this.dbName = dbNameFromUri(uri);
    this.clientFactory = clientFactory;
    this.dataDir = dataDir;
    this.privateDir = path.join(dataDir, 'private', 'books');
    this.coverDir = path.join(dataDir, 'covers');
    fs.mkdirSync(this.privateDir, { recursive: true });
    fs.mkdirSync(this.coverDir, { recursive: true });
    this.db = null; // loaded in init()
    this.mongo = null;
    this.error = null; // last connection/persist error (honest health)
    this.lastLoadAt = 0;
    this._snapshots = new Map(); // collection -> JSON last persisted/loaded
    this._queue = Promise.resolve();
    this._dirty = false;
  }

  async init() {
    const client = await this.clientFactory(this.uri);
    this.mongo = client.db(this.dbName);
    await this.ping(); // throws on bad URI / network / auth — caller degrades honestly
    await this._load();
    // First run on an empty database: create store/settings defaults.
    // NO demo accounts/books are ever seeded in Mongo mode (Phase 5A rule).
    let changed = false;
    if (!this.db.store) { this.db.store = clone(DEFAULT_STORE); changed = true; }
    if (!this.db.settings) { this.db.settings = clone(DEFAULT_SETTINGS); changed = true; }
    if (this.db.settings.commissionPercent === undefined) { this.db.settings.commissionPercent = 15; changed = true; }
    if (this.db.settings.payoutMinCentimes === undefined) { this.db.settings.payoutMinCentimes = 5000; changed = true; }
    if (changed) { this.save(); await this.flush(); }
    await this._indexes();
    this.error = null;
    return this;
  }

  async _indexes() {
    try {
      await this.mongo.collection('users').createIndex({ email: 1 }, { unique: true });
      await this.mongo.collection('entitlements').createIndex({ userId: 1, bookId: 1 });
      await this.mongo.collection('orders').createIndex({ userId: 1, status: 1 });
      await this.mongo.collection('books').createIndex({ status: 1 });
    } catch { /* indexes are an optimisation; _id uniqueness still holds */ }
  }

  async ping() {
    if (!this.mongo) throw new Error('mongodb not initialised');
    await this.mongo.command({ ping: 1 });
    return true;
  }

  async _load() {
    const db = {};
    for (const name of COLLECTIONS) {
      const docs = await this.mongo.collection(name).find({}).toArray();
      db[name] = docs.map(({ _id, ...rest }) => ({ id: rest.id ?? _id, ...rest }));
      this._snapshots.set(name, JSON.stringify(db[name]));
    }
    const meta = await this.mongo.collection('meta').find({}).toArray();
    for (const key of ['store', 'settings']) {
      const doc = meta.find((m) => m._id === key);
      db[key] = doc ? (({ _id, ...rest }) => rest)(doc) : null;
      this._snapshots.set(`meta:${key}`, JSON.stringify(db[key]));
    }
    this.db = db;
    this.lastLoadAt = Date.now();
  }

  // Reload from Atlas if this instance's copy is stale and nothing local
  // is waiting to be written. Called before API requests by app.js.
  async reloadIfStale() {
    if (!this.mongo || this._dirty) return;
    if (Date.now() - this.lastLoadAt < RELOAD_MS) return;
    try {
      await this._load();
      this.error = null;
    } catch (err) {
      this.error = err; // keep serving last known data; health reports it
    }
  }

  // Same contract as JsonStore.save(): called after every mutation.
  // Schedules a serialized write-through; flush() awaits completion.
  save() {
    this._dirty = true;
    this._queue = this._queue.then(() => this._persist()).catch((err) => {
      this.error = err;
    });
    return this._queue;
  }

  async _persist() {
    if (!this._dirty || !this.mongo) return;
    this._dirty = false;
    for (const name of COLLECTIONS) {
      const docs = this.db[name] || [];
      const json = JSON.stringify(docs);
      if (this._snapshots.get(name) === json) continue;
      const ops = docs.map((doc) => ({
        replaceOne: {
          filter: { _id: doc.id },
          replacement: { _id: doc.id, ...clone(doc) },
          upsert: true,
        },
      }));
      ops.push({ deleteMany: { filter: { _id: { $nin: docs.map((d) => d.id) } } } });
      await this.mongo.collection(name).bulkWrite(ops, { ordered: false });
      this._snapshots.set(name, json);
    }
    for (const key of ['store', 'settings']) {
      const json = JSON.stringify(this.db[key]);
      if (this._snapshots.get(`meta:${key}`) === json) continue;
      await this.mongo.collection('meta').bulkWrite([{
        replaceOne: {
          filter: { _id: key },
          replacement: { _id: key, ...clone(this.db[key] || {}) },
          upsert: true,
        },
      }]);
      this._snapshots.set(`meta:${key}`, json);
    }
    this.lastLoadAt = Date.now();
    this.error = null;
  }

  // Await all scheduled writes. Throws if the last write failed, so the
  // API can answer honestly instead of pretending data was saved.
  async flush() {
    await this._queue;
    if (this._dirty) await this.save();
    if (this.error) throw this.error;
  }

  // Admin backup export (Atlas free M0 has no automatic backups):
  // fresh read of every collection, plain JSON, no file contents.
  async exportAll() {
    await this.flush();
    await this._load();
    const out = {
      app: 'KitabOS', exportedAt: new Date().toISOString(),
      store: 'mongodb', database: this.dbName,
      note: 'Metadata backup. PDF/cover files are NOT included (Phase 5B storage).',
      collections: {},
    };
    for (const name of COLLECTIONS) out.collections[name] = clone(this.db[name]);
    out.collections.meta = { store: clone(this.db.store), settings: clone(this.db.settings) };
    return out;
  }
}
