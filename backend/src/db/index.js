// Thin DB adapter so the app runs on node-postgres in production and on PGlite (in-process Postgres) in tests.
// Contract: { query(text, params) -> { rows, rowCount }, exec(sql), tx(fn(db)), ping(), close() }
import pg from 'pg';

// DATE columns stay 'YYYY-MM-DD' strings (no timezone shifting).
// INT8 (bigint identity ids, count(*)) parses to Number so node-pg matches PGlite and the OpenAPI `integer` ids.
// shortcut: exact only below 2^53, upgrade to BigInt/string ids if any bigint column could exceed that.
const parseInt8 = (v) => Number(v);
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(20, parseInt8);

function wrapPgClient(client) {
  return {
    query: async (text, params) => {
      const r = await client.query(text, params);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
    exec: async (sql) => { await client.query(sql); },
  };
}

export function createPgDb({ connectionString, max = 10, statementTimeoutMs = 10_000, searchPath }) {
  const pool = new pg.Pool({
    connectionString,
    ...(searchPath ? { options: `-c search_path=${searchPath}` } : {}),
    max,
    statement_timeout: statementTimeoutMs,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
  // An idle client error must not crash the process; the pool discards the client.
  pool.on('error', (err) => { console.error('[db] idle client error', err.message); });
  const base = wrapPgClient(pool);
  return {
    ...base,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrapPgClient(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async ping() { await pool.query('SELECT 1'); },
    async close() { await pool.end(); },
    stats: () => ({ total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount }),
  };
}

function wrapPglite(conn) {
  return {
    query: async (text, params) => {
      const r = await conn.query(text, params);
      return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
    },
    exec: async (sql) => { await conn.exec(sql); },
  };
}

export async function createPgliteDb() {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite({ parsers: { 1082: (v) => v, 20: parseInt8 } });
  await lite.waitReady;
  const base = wrapPglite(lite);
  return {
    ...base,
    tx: (fn) => lite.transaction((t) => fn(wrapPglite(t))),
    async ping() { await lite.query('SELECT 1'); },
    async close() { await lite.close(); },
    stats: () => ({ total: 1, idle: 1, waiting: 0 }),
  };
}
