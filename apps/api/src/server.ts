import { createDb, loadEnvForApi } from './env.js';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';

loadEnvForApi();
const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const app = buildApp({ db, logLevel: config.LOG_LEVEL });

/**
 * Graceful shutdown: stop accepting new requests, finish in-flight ones,
 * then close the DB pool. Without this, deploys drop user requests.
 */
let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'Shutting down...');
  const forceExit = setTimeout(() => process.exit(1), 10_000).unref();
  await app.close();
  await db.destroy();
  clearTimeout(forceExit);
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: config.PORT, host: '0.0.0.0' });
