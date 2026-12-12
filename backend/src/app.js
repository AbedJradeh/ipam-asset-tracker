import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import pino from 'pino';
import swaggerUi from 'swagger-ui-express';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parse as parseYaml } from 'yaml';
import { errorMiddleware, HttpError } from './lib/errors.js';
import { authenticator, hasRole, requireRole, requireRoleForMethod } from './lib/auth.js';
import { authRouter, usersRouter } from './routes/auth.js';
import { createLoginThrottle } from './lib/loginThrottle.js';
import { auditRouter } from './routes/audit.js';
import { healthRouter } from './routes/health.js';
import { sitesRouter, vlansRouter, assetsRouter, ipAddressesRouter } from './routes/resources.js';
import { subnetsRouter, withUtilization } from './routes/subnets.js';
import { searchRouter } from './routes/search.js';
import { assetImportRouter } from './routes/assetImport.js';
import { createMetrics } from './lib/metrics.js';

export const openapiSpec = parseYaml(readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8'));

export function createApp({ db, config, logger = pino({ level: config.logLevel }) }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.locals.trustAuthUser = config.trustAuthUser === true;
  app.set('etag', false);

  app.use(helmet());
  // Request id: honour a sane upstream X-Request-Id (nginx), else mint one; echoed back and stored in audit rows.
  const genReqId = (req, res) => {
    const inbound = req.headers['x-request-id'];
    const id = typeof inbound === 'string' && /^[\w.:-]{1,64}$/.test(inbound) ? inbound : randomUUID();
    res.setHeader('X-Request-Id', id);
    return id;
  };
  app.use(pinoHttp({ logger, genReqId, autoLogging: { ignore: (req) => /^\/(health|metrics)/.test(req.url) } }));
  const metrics = createMetrics({ db, token: config.metricsToken, version: config.version, collectDefaults: config.nodeEnv !== 'test' });
  app.use(metrics.middleware);
  app.get('/metrics', metrics.handler);
  app.use(express.json({ limit: '100kb' }));

  // Secure cookies in production (TLS at nginx); otherwise only when the request itself arrived over https.
  const secureCookies = config.nodeEnv === 'production';
  const auth = { token: config.apiToken, disabled: config.authDisabled, secureCookies };
  // Health never fails because of a bad credential or a DB outage during the session lookup (soft mode).
  app.get('/health', authenticator(db, auth, { soft: true }));
  app.use(healthRouter(db, { version: config.version, isOperator: (req) => hasRole(req.user, 'admin') }));

  const spec = { ...openapiSpec, info: { ...openapiSpec.info, version: config.version } };
  app.get('/api/openapi.json', (req, res) => res.json(spec));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'IPAM API docs' }));

  app.use('/api', authenticator(db, auth));
  app.use('/api/auth', authRouter(db, {
    sessionTtlHours: config.sessionTtlHours ?? 12, secureCookies,
    throttle: createLoginThrottle({ maxFailures: config.loginIpMaxFailures ?? 20 }),
  })); // login is anonymous
  app.use('/api/audit', requireRole('admin'), auditRouter(db));
  app.use('/api/users', usersRouter(db));
  app.use('/api', requireRoleForMethod({ readsRequireAuth: config.readsRequireAuth === true }));

  app.get('/api/stats', async (req, res) => {
    const [{ rows: [counts] }, { rows: subnets }, { rows: byStatus }, { rows: warranty }] = await Promise.all([
      db.query(`SELECT (SELECT count(*)::int FROM sites) AS sites, (SELECT count(*)::int FROM vlans) AS vlans,
        (SELECT count(*)::int FROM subnets) AS subnets, (SELECT count(*)::int FROM assets) AS assets,
        (SELECT count(*)::int FROM ip_addresses) AS ip_addresses`),
      db.query(`SELECT t.id, t.cidr::text AS cidr, st.code AS site_code, t.description,
        (SELECT count(*)::int FROM ip_addresses i WHERE i.subnet_id = t.id) AS used
        FROM subnets t JOIN sites st ON st.id = t.site_id`),
      db.query('SELECT status, count(*)::int AS n FROM assets GROUP BY status ORDER BY status'),
      db.query(`SELECT id, asset_tag, hostname, warranty_until FROM assets
        WHERE status IN ('in_service', 'spare') AND warranty_until < CURRENT_DATE + 90 ORDER BY warranty_until`),
    ]);
    const top = subnets.map(withUtilization).sort((a, b) => b.utilization - a.utilization).slice(0, 5);
    res.json({
      counts,
      assets_by_status: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
      top_utilized_subnets: top,
      warranty_attention: warranty,
    });
  });

  app.use('/api/sites', sitesRouter(db));
  app.use('/api/vlans', vlansRouter(db));
  app.use('/api/subnets', subnetsRouter(db));
  app.use('/api/ip-addresses', ipAddressesRouter(db));
  app.use('/api/search', searchRouter(db));
  app.use('/api/assets/import', assetImportRouter(db)); // before assetsRouter, whose /:id would claim it
  app.use('/api/assets', assetsRouter(db));

  app.use((req, res, next) => next(new HttpError(404, `no route for ${req.method} ${req.path}`)));
  app.use(errorMiddleware(logger));
  return app;
}
