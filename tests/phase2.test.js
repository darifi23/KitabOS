import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { createApp } from '../server/app.js';
import { DEMO_ADMIN, DEMO_READER } from '../server/seed.js';

let server;
let base;
let dataDir;
let adminCookie;
let readerCookie; // demo reader: seeded entitled to 2 books
let otherCookie; // fresh reader: entitled to nothing
let otherUserId;
let books; // published storefront books
let entitledBook;
let lockedBook;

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

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitabos-p2-test-'));
  const app = await createApp({ dataDir });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;

  adminCookie = (await req('/api/auth/login', { method: 'POST', body: DEMO_ADMIN })).cookie;
  readerCookie = (await req('/api/auth/login', { method: 'POST', body: DEMO_READER })).cookie;
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: { name: 'Other Reader', email: 'other@test.local', password: 'Password123' },
  });
  otherCookie = reg.cookie;
  otherUserId = reg.json.user.id;

  books = (await req('/api/books')).json.books;
  const library = (await req('/api/library', { cookie: readerCookie })).json.items;
  entitledBook = library[0].book;
  lockedBook = books.find((b) => !library.some((i) => i.book.id === b.id));
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('seed: demo reader library has 2 granted books with progress/bookmarks', async () => {
  const r = await req('/api/library', { cookie: readerCookie });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 2);
  assert.ok(r.json.items.every((i) => i.entitlement.source === 'admin_grant'));
  const started = r.json.items.find((i) => i.progress.lastPage === 5);
  assert.ok(started, 'one book seeded at page 5');
  assert.deepEqual(started.progress.bookmarks, [2, 5]);
  assert.equal(started.progress.percent, 42); // 5 of 12 pages
  assert.equal(started.book.entitled, true);
});

test('library isolation: other reader empty, anonymous 401', async () => {
  const other = await req('/api/library', { cookie: otherCookie });
  assert.equal(other.status, 200);
  assert.equal(other.json.items.length, 0);
  assert.equal((await req('/api/library')).status, 401);
});

test('full file: 401 anonymous / 403 non-entitled / 200 entitled + admin', async () => {
  assert.equal((await req(`/api/books/${entitledBook.id}/file`)).status, 401);
  assert.equal((await req(`/api/books/${lockedBook.id}/file`, { cookie: readerCookie })).status, 403);
  assert.equal((await req(`/api/books/${entitledBook.id}/file`, { cookie: otherCookie })).status, 403);

  const full = await req(`/api/books/${entitledBook.id}/file`, { cookie: readerCookie });
  assert.equal(full.status, 200);
  assert.equal((await PDFDocument.load(full.buf)).getPageCount(), 12);

  assert.equal((await req(`/api/books/${lockedBook.id}/file`, { cookie: adminCookie })).status, 200);
});

test('book detail entitled flag: true for entitled, false for others', async () => {
  const mine = await req(`/api/books/${entitledBook.id}`, { cookie: readerCookie });
  assert.equal(mine.json.book.entitled, true);
  assert.equal(mine.json.progress.lastPage, 5);
  const locked = await req(`/api/books/${lockedBook.id}`, { cookie: readerCookie });
  assert.equal(locked.json.book.entitled, false);
  assert.equal(locked.json.progress, null);
  const anon = await req(`/api/books/${entitledBook.id}`);
  assert.equal(anon.json.book.entitled, false);
});

test('admin grant: guards, validation, duplicate, then reading works', async () => {
  // guards
  assert.equal((await req('/api/admin/entitlements', {
    method: 'POST', body: { userId: otherUserId, bookId: lockedBook.id },
  })).status, 401);
  assert.equal((await req('/api/admin/entitlements', {
    method: 'POST', cookie: readerCookie, body: { userId: otherUserId, bookId: lockedBook.id },
  })).status, 403);
  // validation
  assert.equal((await req('/api/admin/entitlements', {
    method: 'POST', cookie: adminCookie, body: { userId: 'nope', bookId: lockedBook.id },
  })).status, 400);
  assert.equal((await req('/api/admin/entitlements', {
    method: 'POST', cookie: adminCookie, body: { userId: otherUserId, bookId: 'nope' },
  })).status, 400);

  const granted = await req('/api/admin/entitlements', {
    method: 'POST', cookie: adminCookie, body: { userId: otherUserId, bookId: lockedBook.id },
  });
  assert.equal(granted.status, 201);
  assert.equal(granted.json.entitlement.source, 'admin_grant');
  assert.equal(granted.json.entitlement.revokedAt, null);

  const dup = await req('/api/admin/entitlements', {
    method: 'POST', cookie: adminCookie, body: { userId: otherUserId, bookId: lockedBook.id },
  });
  assert.equal(dup.status, 409);

  const lib = await req('/api/library', { cookie: otherCookie });
  assert.equal(lib.json.items.length, 1);
  assert.equal(lib.json.items[0].book.id, lockedBook.id);
  assert.equal((await req(`/api/books/${lockedBook.id}/file`, { cookie: otherCookie })).status, 200);

  const list = await req('/api/admin/entitlements', { cookie: adminCookie });
  assert.ok(list.json.entitlements.length >= 3);
  // Phase 4 seed adds a paid demo order, so 'order' entitlements also exist.
  assert.ok(list.json.entitlements.every((e) => ['admin_grant', 'order'].includes(e.source)));
});

test('revoke blocks reading and removes from library; re-grant restores', async () => {
  const list = await req('/api/admin/entitlements', { cookie: adminCookie });
  const mine = list.json.entitlements.find(
    (e) => e.userId === otherUserId && e.bookId === lockedBook.id && !e.revokedAt,
  );
  assert.ok(mine);

  assert.equal((await req(`/api/admin/entitlements/${mine.id}`, { method: 'DELETE', cookie: readerCookie })).status, 403);
  const revoked = await req(`/api/admin/entitlements/${mine.id}`, { method: 'DELETE', cookie: adminCookie });
  assert.equal(revoked.status, 200);
  assert.ok(revoked.json.entitlement.revokedAt);

  assert.equal((await req(`/api/books/${lockedBook.id}/file`, { cookie: otherCookie })).status, 403);
  assert.equal((await req('/api/library', { cookie: otherCookie })).json.items.length, 0);
  assert.equal((await req('/api/admin/entitlements/nope', { method: 'DELETE', cookie: adminCookie })).status, 404);

  const regranted = await req('/api/admin/entitlements', {
    method: 'POST', cookie: adminCookie, body: { userId: otherUserId, bookId: lockedBook.id },
  });
  assert.equal(regranted.status, 201);
  assert.equal((await req(`/api/books/${lockedBook.id}/file`, { cookie: otherCookie })).status, 200);
});

test('progress save/resume + validation + non-entitled blocked', async () => {
  const saved = await req(`/api/books/${entitledBook.id}/progress`, {
    method: 'PUT', cookie: readerCookie, body: { lastPage: 7 },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.progress.lastPage, 7);
  assert.equal(saved.json.progress.percent, 58);

  const resumed = await req(`/api/books/${entitledBook.id}/progress`, { cookie: readerCookie });
  assert.equal(resumed.json.progress.lastPage, 7);
  assert.deepEqual(resumed.json.progress.bookmarks, [2, 5]); // bookmarks kept

  const lib = await req('/api/library', { cookie: readerCookie });
  assert.equal(lib.json.items.find((i) => i.book.id === entitledBook.id).progress.lastPage, 7);

  assert.equal((await req(`/api/books/${entitledBook.id}/progress`, {
    method: 'PUT', cookie: readerCookie, body: { lastPage: 99 },
  })).status, 400);
  assert.equal((await req(`/api/books/${entitledBook.id}/progress`, {
    method: 'PUT', cookie: readerCookie, body: { lastPage: 0 },
  })).status, 400);
  assert.equal((await req(`/api/books/${lockedBook.id}/progress`, { cookie: readerCookie })).status, 403);
  assert.equal((await req(`/api/books/${lockedBook.id}/progress`, {
    method: 'PUT', cookie: readerCookie, body: { lastPage: 3 },
  })).status, 403);
  assert.equal((await req(`/api/books/${entitledBook.id}/progress`)).status, 401);
});

test('bookmarks add (idempotent) / remove + validation', async () => {
  const added = await req(`/api/books/${entitledBook.id}/bookmarks`, {
    method: 'POST', cookie: readerCookie, body: { page: 4 },
  });
  assert.equal(added.status, 201);
  assert.deepEqual(added.json.progress.bookmarks, [2, 4, 5]);

  const again = await req(`/api/books/${entitledBook.id}/bookmarks`, {
    method: 'POST', cookie: readerCookie, body: { page: 4 },
  });
  assert.deepEqual(again.json.progress.bookmarks, [2, 4, 5]); // no duplicate

  const removed = await req(`/api/books/${entitledBook.id}/bookmarks/4`, {
    method: 'DELETE', cookie: readerCookie,
  });
  assert.deepEqual(removed.json.progress.bookmarks, [2, 5]);

  assert.equal((await req(`/api/books/${entitledBook.id}/bookmarks`, {
    method: 'POST', cookie: readerCookie, body: { page: 99 },
  })).status, 400);
  assert.equal((await req(`/api/books/${lockedBook.id}/bookmarks`, {
    method: 'POST', cookie: readerCookie, body: { page: 1 },
  })).status, 403);
});
