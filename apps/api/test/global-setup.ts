import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { createDb, migrateToLatest } from '@recall/db';

/**
 * Starts a throwaway Postgres on port 5433 for the test run, migrates it,
 * and deletes it afterwards. Tests hit a REAL database: no mocks.
 */
const PORT = 5433;
const dataDir = fileURLToPath(new URL('../../../.pgdata-test', import.meta.url));
export const TEST_DATABASE_URL = `postgres://test:test@localhost:${PORT}/recall_test`;

export default async function setup() {
  rmSync(dataDir, { recursive: true, force: true });
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'test', password: 'test', port: PORT, persistent: false });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('recall_test');

  const db = createDb(TEST_DATABASE_URL);
  await migrateToLatest(db);
  await db.destroy();

  process.env.TEST_DATABASE_URL = TEST_DATABASE_URL;

  return async () => {
    await pg.stop();
    rmSync(dataDir, { recursive: true, force: true });
  };
}
