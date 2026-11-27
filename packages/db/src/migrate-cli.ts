import { loadEnv } from './env.js';
import { createDb } from './client.js';
import { migrateToLatest } from './migrate.js';

loadEnv();
const db = createDb(process.env.DATABASE_URL!);

try {
  await migrateToLatest(db);
  console.log('Database is up to date.');
} finally {
  await db.destroy();
}
