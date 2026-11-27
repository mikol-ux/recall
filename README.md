# Recall

TypeScript monorepo starter environment for building **Recall** from scratch.

## Commands

```bash
npm run db:start      # Terminal 1: starts local Postgres (embedded, no Docker needed)
npm run db:migrate    # Terminal 2: runs migrations registered in packages/db/src/migrate.ts
npm run dev           # Starts Fastify API on http://localhost:3000 with watch mode
npm test              # Runs Vitest against a real throwaway Postgres (port 5433)
npm run typecheck     # Runs TypeScript checks across workspaces
```

## Workspace layout

```
apps/api/            Fastify server + Vitest integration test setup
  src/app.ts         Fastify app factory (add your routes & error handler here)
  src/server.ts      Server entrypoint
  src/routes/        Put your route modules here
  test/              Integration tests
packages/db/         PostgreSQL + Kysely setup
  src/schema.ts      Define your table types here
  src/migrations/    Add your migrations here and register them in src/migrate.ts
docs/adr/            Architecture Decision Records
docker-compose.yml   Ready for Milestone 3 once you install Docker Desktop
```
