// Phase 5A tests: MongoDB Atlas adapter selection, health labels,
// no demo seed in Mongo mode, ADMIN_EMAIL bootstrap, persistence across
// app restarts, admin export auth, honest degraded mode.
//
// A faithful in-memory fake stands in for the official mongodb driver
// client (same surface the adapter uses: db().collection().find/bulkWrite/
// createIndex + db().command ping). This proves adapter logic, NOT a real
// Atlas connection — that proof happens after Waha pastes MONGODB_URI
// (see docs/ATLAS_SETUP.md + docs/PHASE5A_GATE.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { dbNameFromUri } from '../server/mongo-store.js';

const clone = (v) => JSON.parse(JSON.stringify(v));

function makeFakeMongo() {
  const backing = new Map(); // collection name -> Map(_id -> doc)
  const state = { failWrites: false };
  const coll = (name) => {
    if (!backing.has(name)) backing.set(name, new Map());
    const docs = backing.get(name);
    return {
      find: () => ({ toArray: async () => [...docs.values()].map(clone) }),
      createIndex: async () => 'ok',
      bulkWrite: async (ops) => {
        if (state.failWrites) throw new Error('fake write failure');
        for (const op of ops) {
          if (op.replaceOne) docs.set(op.replaceOne.filter._id, clone(op.replaceOne.replacement));
          if (op.deleteMany) {
            const keep = new Set(op.deleteMany.filter._id.$nin);
            for (const key of [...docs.keys()]) if (!keep.has(key)) docs.delete(key);
          }
        }
        return { ok: 1 };
      },
    };
  };
  const client = {
    db: () => ({ collection: coll, command: async () => ({ ok: 1 }) }),
  };
  return { backing, state, factory: async () => client };
}

async function startApp(opts) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitabos-p5a-test-'));
  const app = await createApp({ dataDir, ...opts });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (p, { method = 'GET', body, cookie } = {}) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const stop = () => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); };
  return { req, stop, app };
}

test('dbNameFromUri: path name wins, default kitabos', () => {
  assert.equal(dbNameFromUri('mongodb+srv://u:p@cluster0.mongodb.net/kitabos?retryWrites=true'), 'kitabos');
  assert.equal(dbNameFromUri('mongodb+srv://u:p@cluster0.mongodb.net/?retryWrites=true'), 'kitabos');
  assert.equal(dbNameFromUri('mongodb+srv://u:p@cluster0.mongodb.net/my-db'), 'my-db');
});

test('demo mode health: json-ephemeral, atlasConnected false, demo seed on', async () => {
  const { req, stop } = await startApp({ mongoUri: '' });
  try {
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.store, 'json-ephemeral');
    assert.equal(health.json.atlasConnected, false);
    assert.equal(health.json.demoSeed, true);
    assert.match(health.json.database, /NOT connected/);
    const books = await req('/api/books');
    assert.equal(books.json.books.length, 4); // demo seed present
  } finally { stop(); }
});

test('mongo mode: health mongodb, NO demo seed, admin bootstrap, persistence, export', async () => {
  const fake = makeFakeMongo();
  const opts = {
    mongoUri: 'mongodb+srv://fake/fake@cluster.mongodb.net/kitabos',
    adminEmail: 'waha@example.com',
    mongoClientFactory: fake.factory,
  };
  let categoryId;
  {
    const { req, stop } = await startApp(opts);
    try {
      const health = await req('/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.json.ok, true);
      assert.equal(health.json.store, 'mongodb');
      assert.equal(health.json.atlasConnected, true);
      assert.equal(health.json.demoSeed, false);
      // No demo data seeded:
      assert.equal((await req('/api/books')).json.books.length, 0);
      assert.equal((await req('/api/categories')).json.categories.length, 0);
      const demoLogin = await req('/api/auth/login', {
        method: 'POST', body: { email: 'admin@kitabos.local', password: 'Admin123!' },
      });
      assert.equal(demoLogin.status, 401);
      // ADMIN_EMAIL registration becomes admin:
      const admin = await req('/api/auth/register', {
        method: 'POST',
        body: { name: 'Waha', email: 'Waha@Example.com', password: 'StrongPass123' },
      });
      assert.equal(admin.status, 201);
      assert.equal(admin.json.user.role, 'admin');
      // Normal registration stays reader:
      const reader = await req('/api/auth/register', {
        method: 'POST',
        body: { name: 'Reader', email: 'reader@example.com', password: 'StrongPass123' },
      });
      assert.equal(reader.json.user.role, 'reader');
      // Admin creates a category (write-through to fake Atlas):
      const cat = await req('/api/admin/categories', {
        method: 'POST', cookie: admin.cookie,
        body: { name: { ar: 'أعمال', fr: 'Business', en: 'Business' } },
      });
      assert.equal(cat.status, 201);
      categoryId = cat.json.category.id;
      // Export: anon 401, reader 403, admin 200 with the category inside:
      assert.equal((await req('/api/admin/export')).status, 401);
      assert.equal((await req('/api/admin/export', { cookie: reader.cookie })).status, 403);
      const exp = await req('/api/admin/export', { cookie: admin.cookie });
      assert.equal(exp.status, 200);
      assert.equal(exp.json.store, 'mongodb');
      assert.ok(exp.json.collections.categories.some((c) => c.id === categoryId));
      assert.ok(exp.json.collections.users.some((u) => u.email === 'waha@example.com' && u.role === 'admin'));
    } finally { stop(); }
  }
  // "Restart": a brand-new app instance on the same Atlas data must see
  // the admin + category — this is the persistence proof shape.
  {
    const { req, stop } = await startApp(opts);
    try {
      const login = await req('/api/auth/login', {
        method: 'POST', body: { email: 'waha@example.com', password: 'StrongPass123' },
      });
      assert.equal(login.status, 200);
      assert.equal(login.json.user.role, 'admin');
      const cats = await req('/api/categories');
      assert.ok(cats.json.categories.some((c) => c.id === categoryId));
      // Bootstrap is one-time: ADMIN_EMAIL is taken, a second account
      // with a different email is a reader even though env is still set.
      const other = await req('/api/auth/register', {
        method: 'POST',
        body: { name: 'Other', email: 'other@example.com', password: 'StrongPass123' },
      });
      assert.equal(other.json.user.role, 'reader');
    } finally { stop(); }
  }
});

test('mongo mode write failure: mutation answers 500, never fake success', async () => {
  const fake = makeFakeMongo();
  const { req, stop } = await startApp({
    mongoUri: 'mongodb+srv://fake/fake@cluster.mongodb.net/kitabos',
    adminEmail: 'waha@example.com',
    mongoClientFactory: fake.factory,
  });
  try {
    fake.state.failWrites = true;
    const res = await req('/api/auth/register', {
      method: 'POST',
      body: { name: 'Waha', email: 'waha@example.com', password: 'StrongPass123' },
    });
    assert.equal(res.status, 500);
    assert.match(res.json.error, /NOT saved/);
    const health = await req('/api/health');
    assert.equal(health.status, 503);
    assert.equal(health.json.ok, false);
  } finally { stop(); }
});

test('mongo unreachable at startup: degraded 503, no silent demo fallback', async () => {
  const { req, stop } = await startApp({
    mongoUri: 'mongodb+srv://fake/fake@cluster.mongodb.net/kitabos',
    mongoClientFactory: async () => { throw new Error('connection refused'); },
  });
  try {
    const health = await req('/api/health');
    assert.equal(health.status, 503);
    assert.equal(health.json.ok, false);
    assert.equal(health.json.store, 'mongodb');
    assert.equal(health.json.atlasConnected, false);
    // API blocked honestly — demo books must NOT appear:
    const books = await req('/api/books');
    assert.equal(books.status, 503);
  } finally { stop(); }
});
