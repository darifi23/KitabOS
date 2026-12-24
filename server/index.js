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
  console.log(`KitabOS Phase 3 local server (manual/mock payment): http://localhost:${PORT}`);
  console.log(`Data dir: ${dataDir} (local JSON store — MongoDB Atlas NOT connected)`);
});
