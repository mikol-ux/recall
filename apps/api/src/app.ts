import Fastify from 'fastify';
import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { DB } from '@recall/db';
import { registerErrorHandler } from './error.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: Kysely<DB>;
  }
}

export interface AppOptions {
  db: Kysely<DB>;
  logLevel?: string;
}

export function buildApp({ db, logLevel = 'info' }: AppOptions) {
  const app = Fastify({
    logger: { level: logLevel },
  });

  app.decorate('db', db);
  registerErrorHandler(app);

  app.get('/health', async () => {
    await sql`select 1`.execute(db);
    return { status: 'ok' };
  });

  // Register your routes and error handler here

  return app;
}
