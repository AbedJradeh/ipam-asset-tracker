// Shared HTTP lifecycle: listen, keep-alive tuning, graceful shutdown. Used by server.js and dev-lite.js.
import { createApp } from './app.js';
import { purgeExpiredSessions } from './db/users.js';

const PURGE_EVERY_MS = 60 * 60_000;

export function serve({ db, config, logger }) {
  const app = createApp({ db, config, logger });
  const server = app.listen(config.port, () => logger.info({ port: config.port, version: config.version }, 'ipam api listening'));
  server.keepAliveTimeout = 65_000; // > nginx upstream keepalive_timeout
  server.headersTimeout = 66_000;
  // Expired sessions are useless rows; sign-in also purges, but an idle instance must not grow the table forever.
  const purge = () => purgeExpiredSessions(db)
    .then((n) => n && logger.info({ purged: n }, 'expired sessions purged'))
    .catch((err) => logger.warn({ err }, 'session purge failed'));
  const purgeTimer = setInterval(purge, PURGE_EVERY_MS);
  purgeTimer.unref();

  let closing = false;
  async function shutdown(signal) {
    if (closing) return;
    closing = true;
    clearInterval(purgeTimer);
    logger.info({ signal }, 'shutting down');
    const force = setTimeout(() => { logger.error('forced exit after 10s'); process.exit(1); }, 10_000);
    force.unref();
    server.close(async () => {
      await db.close().catch((err) => logger.error({ err }, 'db close failed'));
      process.exit(0);
    });
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));
  return server;
}
