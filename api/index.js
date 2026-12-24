// Vercel serverless entry — FREE STAGING ONLY (Waha's phone test).
//
// Topology: one origin. vercel.json rewrites every path here with the
// original path in ?__path=/...; this handler restores req.url and
// delegates to the same Express app used locally (server/app.js), which
// serves the API, /pdfjs assets and the built client/dist. Same-origin
// => the httpOnly session cookie works with SameSite=Lax + Secure.
//
// Storage: EPHEMERAL. The JSON store, private book PDFs, covers and any
// admin uploads live under /tmp on Vercel and are seeded with demo data
// on cold start (seed is idempotent). Data resets on cold start /
// redeploy and is not shared between instances. Demo accounts are
// public test-only; payment is manual/mock — no real money, no real
// customer data. Not for production.
import crypto from 'node:crypto';
import path from 'node:path';

// Must be set before server/auth.js is imported (it reads SESSION_SECRET
// once). Ephemeral per-instance secret: staging sessions simply stop
// working after a cold start, matching the ephemeral demo data. The
// public local-dev default is never used on a public URL. A real
// SESSION_SECRET env var, if configured on Vercel, takes precedence.
if (!process.env.SESSION_SECRET) {
  process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
}
process.env.KITABOS_STAGING = '1';

const { createApp } = await import('../server/app.js');

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : '/tmp/kitabos-data';

const app = await createApp({ dataDir });

export default function handler(req, res) {
  // Vercel rewrite passes the original path as ?__path=/...
  try {
    const url = new URL(req.url, 'http://localhost');
    const original = url.searchParams.get('__path');
    if (original) {
      url.searchParams.delete('__path');
      const qs = url.searchParams.toString();
      req.url = original + (qs ? `?${qs}` : '');
    }
  } catch { /* keep req.url as-is */ }
  return app(req, res);
}
