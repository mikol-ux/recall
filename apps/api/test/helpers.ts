import { createDb } from '@recall/db';
import { buildApp } from '../src/app.js';

export function createTestApp() {
  const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://test:test@localhost:5433/recall_test');
  const app = buildApp({ db, logLevel: 'silent' });

  return {
    app,
    db,
    async close() {
      await app.close();
      await db.destroy();
    },
  };
}
