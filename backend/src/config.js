import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** Fails fast on unsafe production config instead of starting half-secured. */
export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const authDisabled = env.AUTH_DISABLED === 'true';
  const cfg = {
    nodeEnv,
    port: Number(env.PORT || 3000),
    databaseUrl: env.DATABASE_URL,
    apiToken: env.API_TOKEN || '',
    // Bearer token Prometheus sends to GET /metrics; unset = endpoint disabled (404).
    metricsToken: env.METRICS_TOKEN || '',
    authDisabled,
    logLevel: env.LOG_LEVEL || (nodeEnv === 'test' ? 'silent' : 'info'),
    trustProxy: env.TRUST_PROXY ?? 'loopback, linklocal, uniquelocal',
    // Only set behind the OIDC edge (docker-compose.oidc.yml): the API port must not be reachable except via nginx.
    trustAuthUser: env.TRUST_AUTH_USER === 'true',
    version: env.APP_VERSION || pkg.version,
    sessionTtlHours: Number(env.SESSION_TTL_HOURS || 12),
    // true: every /api read needs a signed-in user (viewer+) or the service token; default keeps reads public.
    readsRequireAuth: env.READS_REQUIRE_AUTH === 'true',
    // Failed sign-ins allowed per client address per 15 minutes before 429.
    loginIpMaxFailures: Number(env.LOGIN_IP_MAX_FAILURES || 20),
  };
  const errors = [];
  if (!cfg.databaseUrl) errors.push('DATABASE_URL is required');
  if (!Number.isInteger(cfg.sessionTtlHours) || cfg.sessionTtlHours < 1 || cfg.sessionTtlHours > 720) errors.push('SESSION_TTL_HOURS must be 1-720');
  if (!Number.isInteger(cfg.loginIpMaxFailures) || cfg.loginIpMaxFailures < 1 || cfg.loginIpMaxFailures > 10_000) errors.push('LOGIN_IP_MAX_FAILURES must be 1-10000');
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) errors.push('PORT must be 1-65535');
  if (nodeEnv === 'production') {
    if (authDisabled) errors.push('AUTH_DISABLED=true is not allowed in production');
    if (cfg.apiToken.length < 24) errors.push('API_TOKEN must be at least 24 characters in production');
    if (cfg.metricsToken && cfg.metricsToken.length < 24) errors.push('METRICS_TOKEN must be at least 24 characters in production');
  } else if (!cfg.apiToken && !authDisabled) {
    errors.push('API_TOKEN is required (or set AUTH_DISABLED=true for local development)');
  }
  if (errors.length) throw new Error(`invalid configuration:\n - ${errors.join('\n - ')}`);
  return cfg;
}
