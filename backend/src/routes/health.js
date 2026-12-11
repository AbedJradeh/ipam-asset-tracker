import { Router } from 'express';
import { pendingMigrations } from '../db/migrate.js';

const withTimeout = (p, ms) => Promise.race([
  p,
  new Promise((_, rej) => { const t = setTimeout(() => rej(new Error(`timed out after ${ms}ms`)), ms); t.unref?.(); }),
]);

// isOperator(req) -> boolean. Anonymous callers (load balancers, the deploy gate) get status only;
// process / pool / migration / error detail is fingerprinting material and needs the bearer token.
export function healthRouter(db, { version, timeoutMs = 2000, isOperator = () => false } = {}) {
  const r = Router();
  const startedAt = Date.now();

  // Liveness: process is up and the event loop answers. Never touches the DB (DB outages must not restart the API).
  r.get('/health/live', (req, res) => {
    res.json({ status: 'ok', uptime_s: Math.round(process.uptime()) });
  });

  // Readiness: DB reachable and schema fully migrated.
  r.get('/health', async (req, res) => {
    const t0 = process.hrtime.bigint();
    const database = { status: 'ok' };
    try {
      await withTimeout(db.ping(), timeoutMs);
      database.latency_ms = Number((process.hrtime.bigint() - t0) / 1000n) / 1000;
      const pending = await withTimeout(pendingMigrations(db), timeoutMs);
      database.pending_migrations = pending;
      if (pending.length) database.status = 'migrations_pending';
      database.pool = db.stats();
    } catch (err) {
      database.status = 'unreachable';
      database.error = err.message;
    }
    const ok = database.status === 'ok';
    res.set('Cache-Control', 'no-store').status(ok ? 200 : 503);
    if (!isOperator(req)) {
      return res.json({ status: ok ? 'ok' : 'degraded', version, database: { status: database.status } });
    }
    const mem = process.memoryUsage();
    res.json({
      status: ok ? 'ok' : 'degraded',
      version,
      process: {
        status: 'ok',
        pid: process.pid,
        node: process.version,
        uptime_s: Math.round((Date.now() - startedAt) / 1000),
        rss_mb: Math.round(mem.rss / 1048576),
        heap_used_mb: Math.round(mem.heapUsed / 1048576),
      },
      database,
      timestamp: new Date().toISOString(),
    });
  });

  return r;
}
