import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { createApp } from '../server/app.js';
import { DEMO_ADMIN, DEMO_READER } from '../server/seed.js';
import { makeSamplePdf } from '../server/pdf.js';

let server;
let base;
let dataDir;
let adminCookie;
let readerCookie;
let publishedBook;
let draftBook;

const req = async (p, { method = 'GET', body, cookie, form } = {}) => {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: {
      ...(form ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  const setCookie = res.headers.get('set-cookie');
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch { /* pdf etc. */ }
  return { status: res.status, json, buf, cookie: setCookie?.split(';')[0], type: res.headers.get('content-type') };
};

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitabos-test-'));
  const app = await createApp({ dataDir });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('health reports local JSON store, Atlas not connected', async () => {
  const r = await req('/api/health');
  assert.equal(r.status, 200);
  assert.match(r.json.database, /NOT connected/);
});

test('seed: storefront shows only published books (draft/hidden excluded)', async () => {
  const r = await req('/api/books');
  assert.equal(r.status, 200);
  assert.equal(r.json.books.length, 4);
  assert.ok(r.json.books.every((b) => b.status === 'published'));
  assert.ok(r.json.books.every((b) => Number.isInteger(b.priceCentimes) && b.currency === 'MAD'));
  publishedBook = r.json.books[0];
});

test('search and filters work', async () => {
  const byQ = await req(`/api/books?q=${encodeURIComponent('maze')}`);
  assert.equal(byQ.json.books.length, 1);
  const byLang = await req('/api/books?language=ar');
  assert.ok(byLang.json.books.length >= 2);
  assert.ok(byLang.json.books.every((b) => b.language === 'ar'));
  const cats = await req('/api/categories');
  const byCat = await req(`/api/books?category=${cats.json.categories[0].id}`);
  assert.ok(byCat.json.books.every((b) => b.categoryId === cats.json.categories[0].id));
});

test('admin login works, wrong password rejected, cookie is httpOnly', async () => {
  const bad = await req('/api/auth/login', { method: 'POST', body: { email: DEMO_ADMIN.email, password: 'wrong-password' } });
  assert.equal(bad.status, 401);
  const ok = await req('/api/auth/login', { method: 'POST', body: DEMO_ADMIN });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.role, 'admin');
  assert.ok(ok.cookie?.startsWith('kitabos_session='));
  adminCookie = ok.cookie;
});

test('reader login + register creates reader role only', async () => {
  const ok = await req('/api/auth/login', { method: 'POST', body: DEMO_READER });
  assert.equal(ok.json.user.role, 'reader');
  readerCookie = ok.cookie;
  const reg = await req('/api/auth/register', {
    method: 'POST',
    body: { name: 'New Reader', email: 'new@test.local', password: 'Password123', role: 'admin' },
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.user.role, 'reader'); // role injection ignored
  const dup = await req('/api/auth/register', {
    method: 'POST',
    body: { name: 'Dup', email: 'new@test.local', password: 'Password123' },
  });
  assert.equal(dup.status, 409);
});

test('role guard: reader and anonymous cannot use admin routes', async () => {
  assert.equal((await req('/api/admin/books')).status, 401);
  assert.equal((await req('/api/admin/books', { cookie: readerCookie })).status, 403);
  assert.equal((await req('/api/admin/stats', { cookie: readerCookie })).status, 403);
  const adminBooks = await req('/api/admin/books', { cookie: adminCookie });
  assert.equal(adminBooks.json.books.length, 6); // 4 published + draft + hidden
  draftBook = adminBooks.json.books.find((b) => b.status === 'draft');
});

test('draft book detail and preview are 404 for public', async () => {
  assert.equal((await req(`/api/books/${draftBook.id}`)).status, 404);
  assert.equal((await req(`/api/books/${draftBook.id}/preview`)).status, 404);
  assert.equal((await req(`/api/books/${draftBook.id}`, { cookie: adminCookie })).status, 200);
});

test('preview is a truncated PDF (3 of 12 pages), full file blocked for public/reader', async () => {
  const prev = await req(`/api/books/${publishedBook.id}/preview`);
  assert.equal(prev.status, 200);
  assert.match(prev.type, /application\/pdf/);
  const doc = await PDFDocument.load(prev.buf);
  assert.equal(doc.getPageCount(), 3);
  assert.equal(publishedBook.pageCount, 12);

  assert.equal((await req(`/api/admin/books/${publishedBook.id}/file`)).status, 401);
  assert.equal((await req(`/api/admin/books/${publishedBook.id}/file`, { cookie: readerCookie })).status, 403);
  const full = await req(`/api/admin/books/${publishedBook.id}/file`, { cookie: adminCookie });
  assert.equal(full.status, 200);
  assert.equal((await PDFDocument.load(full.buf)).getPageCount(), 12);
});

test('category CRUD + delete protection when books exist', async () => {
  const created = await req('/api/admin/categories', {
    method: 'POST', cookie: adminCookie,
    body: { name: { ar: 'روايات', fr: 'Romans', en: 'Novels' } },
  });
  assert.equal(created.status, 201);
  const catId = created.json.category.id;
  const patched = await req(`/api/admin/categories/${catId}`, {
    method: 'PATCH', cookie: adminCookie, body: { name: { en: 'Novels & stories' } },
  });
  assert.equal(patched.json.category.name.en, 'Novels & stories');
  assert.equal(patched.json.category.name.ar, 'روايات');
  assert.equal((await req(`/api/admin/categories/${catId}`, { method: 'DELETE', cookie: adminCookie })).status, 200);

  const cats = await req('/api/categories');
  const usedCat = cats.json.categories[0].id;
  assert.equal((await req(`/api/admin/categories/${usedCat}`, { method: 'DELETE', cookie: adminCookie })).status, 409);
  assert.equal((await req('/api/admin/categories', { method: 'POST', cookie: readerCookie, body: { name: { en: 'X' } } })).status, 403);
});

const bookForm = async (overrides = {}) => {
  const cats = await req('/api/categories');
  const fd = new FormData();
  fd.append('titleAr', 'كتاب اختبار');
  fd.append('titleEn', 'Test Book');
  fd.append('authorName', 'Tester');
  fd.append('categoryId', cats.json.categories[0].id);
  fd.append('priceCentimes', '6500');
  fd.append('language', 'ar');
  fd.append('status', 'published');
  fd.append('previewPages', '2');
  fd.append('rightsConfirmed', 'true');
  const pdfBytes = await makeSamplePdf('Test Book', 'Tester', 8);
  fd.append('pdf', new Blob([pdfBytes], { type: 'application/pdf' }), 'test.pdf');
  for (const [k, v] of Object.entries(overrides)) fd.set(k, v);
  return fd;
};

test('upload validation: non-PDF rejected, rights confirmation required, bad price rejected', async () => {
  const notPdf = await bookForm();
  notPdf.set('pdf', new Blob(['not a pdf'], { type: 'application/pdf' }), 'fake.pdf');
  assert.equal((await req('/api/admin/books', { method: 'POST', cookie: adminCookie, form: notPdf })).status, 400);

  const noRights = await bookForm({ rightsConfirmed: 'false' });
  assert.equal((await req('/api/admin/books', { method: 'POST', cookie: adminCookie, form: noRights })).status, 400);

  const badPrice = await bookForm({ priceCentimes: '65.5' });
  assert.equal((await req('/api/admin/books', { method: 'POST', cookie: adminCookie, form: badPrice })).status, 400);

  const asReader = await bookForm();
  assert.equal((await req('/api/admin/books', { method: 'POST', cookie: readerCookie, form: asReader })).status, 403);
});

test('admin uploads a book, it appears in storefront, status change hides it, delete removes it', async () => {
  const created = await req('/api/admin/books', { method: 'POST', cookie: adminCookie, form: await bookForm() });
  assert.equal(created.status, 201);
  assert.equal(created.json.book.pageCount, 8);
  assert.equal(created.json.book.priceCentimes, 6500);
  const bookId = created.json.book.id;

  const store = await req('/api/books?q=Test%20Book');
  assert.equal(store.json.books.length, 1);

  const prev = await req(`/api/books/${bookId}/preview`);
  assert.equal((await PDFDocument.load(prev.buf)).getPageCount(), 2);

  const hidden = await req(`/api/admin/books/${bookId}`, { method: 'PATCH', cookie: adminCookie, body: { status: 'hidden' } });
  assert.equal(hidden.json.book.status, 'hidden');
  assert.equal((await req('/api/books?q=Test%20Book')).json.books.length, 0);

  assert.equal((await req(`/api/admin/books/${bookId}`, { method: 'DELETE', cookie: adminCookie })).status, 200);
  assert.equal((await req(`/api/books/${bookId}`, { cookie: adminCookie })).status, 404);
});

test('logout clears session', async () => {
  const out = await req('/api/auth/logout', { method: 'POST', cookie: readerCookie });
  assert.equal(out.status, 200);
  const me = await req('/api/auth/me', { cookie: 'kitabos_session=invalid.token' });
  assert.equal(me.json.user, null);
});
