import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';

/**
 * Runs a real PostgreSQL server from npm (no Docker needed).
 * Data persists in <repo>/.pgdata. Stop with Ctrl+C.
 *
 * In Milestone 3 you'll replace this with `docker compose up postgres`.
 */
const dataDir = fileURLToPath(new URL('../../../.pgdata', import.meta.url));

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'recall',
  password: 'recall',
  port: 5432,
  persistent: true,
});

if (!existsSync(dataDir)) {
  console.log('Initialising new Postgres data directory...');
  await pg.initialise();
}

await pg.start();

try {
  await pg.createDatabase('recall');
  console.log('Created database "recall".');
} catch {
  // already exists
}

console.log('Postgres running at postgres://recall:recall@localhost:5432/recall  (Ctrl+C to stop)');

const shutdown = async () => {
  console.log('\nStopping Postgres...');
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// keep the process alive
setInterval(() => {}, 1 << 30);
