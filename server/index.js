import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 4000;
const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');

const app = await createApp({ dataDir });
app.listen(PORT, () => {
  console.log(`KitabOS Phase 5A local server (manual/mock payment): http://localhost:${PORT}`);
  console.log(process.env.MONGODB_URI
    ? 'Store: MongoDB Atlas (MONGODB_URI set) — no demo seed; files local until Phase 5B'
    : `Data dir: ${dataDir} (demo JSON store — set MONGODB_URI for Atlas, see docs/ATLAS_SETUP.md)`);
});
