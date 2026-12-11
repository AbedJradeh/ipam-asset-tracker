// Zero-dependency dev mode: the real API on in-memory Postgres (PGlite, WASM), migrated and seeded on boot.
// Data is lost on exit. For frontend work and demos without Docker/Postgres; never for production.
import pino from 'pino';
import { loadConfig } from './config.js';
import { createPgliteDb } from './db/index.js';
import { migrate, seed } from './db/migrate.js';
import { serve } from './serve.js';

if (process.env.NODE_ENV === 'production') {
  console.error('dev-lite refuses to run with NODE_ENV=production');
  process.exit(1);
}
const config = loadConfig({ API_TOKEN: 'dev-lite-token-change-me', ...process.env, DATABASE_URL: 'pglite://memory' });
const logger = pino({ level: config.logLevel });
const db = await createPgliteDb();
await migrate(db, { log: (m) => logger.info(m) });
await seed(db, { log: (m) => logger.info(m) });
logger.warn('in-memory PGlite database: all changes are discarded on exit');
serve({ db, config, logger });
