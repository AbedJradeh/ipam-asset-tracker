import client from 'prom-client';
import { createHash, timingSafeEqual } from 'node:crypto';
import { withUtilization } from '../routes/subnets.js';

// Label cardinality guard: one series per subnet is the point of the exporter, but an unbounded table
// must not blow up Prometheus. Subnets past the cap are dropped (largest utilization kept) and counted.
export const MAX_SUBNET_SERIES = 1000;

const digest = (s) => createHash('sha256').update(String(s)).digest();
const tokenMatches = (header, token) => {
  const m = /^Bearer (.+)$/.exec(header || '');
  return Boolean(m) && timingSafeEqual(digest(m[1]), digest(token));
};

// Route template, not the raw URL: /api/subnets/:id, never /api/subnets/42 (bounded label set).
const routeLabel = (req) => (req.route ? `${req.baseUrl}${req.route.path === '/' ? '' : req.route.path}` || '/' : 'unmatched');

export function createMetrics({ db, token, version, collectDefaults = true }) {
  const registry = new client.Registry();
  if (collectDefaults) client.collectDefaultMetrics({ register: registry, prefix: 'ipam_' });

  const httpDuration = new client.Histogram({
    name: 'ipam_http_request_duration_seconds',
    help: 'API request latency by route template and status code',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });
  const g = (name, help, labelNames = []) => new client.Gauge({ name, help, labelNames, registers: [registry] });
  const buildInfo = g('ipam_build_info', 'Running version (value is always 1)', ['version']);
  const dbUp = g('ipam_db_up', '1 if the last scrape could query PostgreSQL');
  const pool = g('ipam_db_pool_clients', 'pg pool clients by state', ['state']);
  const utilization = g('ipam_subnet_utilization_ratio', 'Assigned/reserved addresses over usable addresses (0-1)', ['subnet', 'site']);
  const free = g('ipam_subnet_free_addresses', 'Usable addresses not yet allocated', ['subnet', 'site']);
  const truncated = g('ipam_subnet_series_dropped', `Subnets not exported because of the ${MAX_SUBNET_SERIES}-series cap`);
  const assets = g('ipam_assets', 'Assets by lifecycle status', ['status']);
  const warranty = g('ipam_assets_warranty_expiring', 'In-service/spare assets whose warranty ends within 90 days');
  buildInfo.set({ version }, 1);

  // Queried on scrape, not on a timer: no background work when nobody is scraping.
  async function refresh() {
    for (const [state, n] of Object.entries(db.stats())) pool.set({ state }, n);
    try {
      const [{ rows: subnets }, { rows: byStatus }, { rows: [w] }] = await Promise.all([
        db.query(`SELECT t.cidr::text AS cidr, st.code AS site,
          (SELECT count(*)::int FROM ip_addresses i WHERE i.subnet_id = t.id) AS used
          FROM subnets t JOIN sites st ON st.id = t.site_id`),
        db.query('SELECT status, count(*)::int AS n FROM assets GROUP BY status'),
        db.query(`SELECT count(*)::int AS n FROM assets
          WHERE status IN ('in_service', 'spare') AND warranty_until < CURRENT_DATE + 90`),
      ]);
      const rows = subnets.map(withUtilization).sort((a, b) => b.utilization - a.utilization);
      utilization.reset(); free.reset(); assets.reset(); // deleted subnets/statuses must not linger as stale series
      for (const s of rows.slice(0, MAX_SUBNET_SERIES)) {
        const labels = { subnet: s.cidr, site: s.site };
        // Not s.utilization/100: that is a 2-decimal percent, so 1 host in a /16 (0.0015%) would export as 0.
        utilization.set(labels, s.usable === '0' ? 0 : Number(s.used) / Number(s.usable));
        free.set(labels, Math.max(0, Number(BigInt(s.usable) - BigInt(s.used))));
      }
      truncated.set(Math.max(0, rows.length - MAX_SUBNET_SERIES));
      for (const r of byStatus) assets.set({ status: r.status }, r.n);
      warranty.set(w.n);
      dbUp.set(1);
    } catch {
      dbUp.set(0); // keep serving process metrics; the alert on ipam_db_up == 0 carries the outage
    }
  }

  const middleware = (req, res, next) => {
    if (req.path === '/metrics') return next();
    const end = httpDuration.startTimer();
    res.on('finish', () => end({ method: req.method, route: routeLabel(req), status_code: res.statusCode }));
    next();
  };

  // No token configured -> the endpoint does not exist. It is also never proxied by nginx (internal network only).
  const handler = async (req, res) => {
    if (!token) return res.status(404).json({ error: 'not_found', message: 'metrics disabled (set METRICS_TOKEN)' });
    if (!tokenMatches(req.headers.authorization, token)) {
      return res.status(401).set('WWW-Authenticate', 'Bearer').json({ error: 'unauthorized', message: 'bad metrics token' });
    }
    await refresh();
    res.set('Content-Type', registry.contentType).set('Cache-Control', 'no-store').send(await registry.metrics());
  };

  return { registry, middleware, handler };
}
