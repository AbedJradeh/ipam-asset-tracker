// Forward-only SQL migration runner. Each file runs in its own transaction under an advisory lock,
// so two replicas starting at once cannot double-apply.
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.join(here, '..', 'migrations');
export const SEED_FILE = path.join(here, '..', 'seeds', 'demo.sql');
const LOCK_KEY = 4207341; // arbitrary, stable

export async function listMigrations(dir = MIGRATIONS_DIR) {
  const files = (await readdir(dir)).filter((f) => /^\d{3}_[\w-]+\.sql$/.test(f)).sort();
  return files.map((f) => ({ version: f.slice(0, 3), file: f, path: path.join(dir, f) }));
}

export async function migrate(db, { dir = MIGRATIONS_DIR, log = () => {} } = {}) {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version text PRIMARY KEY, file text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const applied = [];
  for (const m of await listMigrations(dir)) {
    const done = await db.tx(async (t) => {
      await t.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
      const { rows } = await t.query('SELECT 1 FROM schema_migrations WHERE version = $1', [m.version]);
      if (rows.length) return false;
      await t.exec(await readFile(m.path, 'utf8'));
      await t.query('INSERT INTO schema_migrations (version, file) VALUES ($1, $2)', [m.version, m.file]);
      return true;
    });
    if (done) { applied.push(m.file); log(`applied ${m.file}`); }
  }
  return applied;
}

export async function pendingMigrations(db, dir = MIGRATIONS_DIR) {
  const all = await listMigrations(dir);
  let appliedVersions = new Set();
  try {
    const { rows } = await db.query('SELECT version FROM schema_migrations');
    appliedVersions = new Set(rows.map((r) => r.version));
  } catch (err) {
    if (err.code !== '42P01') throw err; // undefined_table => nothing applied yet
  }
  return all.filter((m) => !appliedVersions.has(m.version)).map((m) => m.file);
}

/** Seeds only an empty database unless force=true (which truncates first). */
export async function seed(db, { force = false, log = () => {} } = {}) {
  const sql = await readFile(SEED_FILE, 'utf8');
  return db.tx(async (t) => {
    const { rows } = await t.query('SELECT count(*)::int AS n FROM sites');
    if (rows[0].n > 0 && !force) { log('seed skipped: database not empty (use --force)'); return false; }
    if (force) await t.exec('TRUNCATE ip_addresses, subnets, vlans, assets, sites RESTART IDENTITY CASCADE');
    await t.exec(sql);
    log('seed applied');
    return true;
  });
}
