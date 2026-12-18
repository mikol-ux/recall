# ADR-001: Kysely + PostgreSQL Over Heavyweight ORMs

## Context
Recall requires multi-tenant Row-Level Security, composite descending indexes, `tsvector` full-text search, `pgvector` support, read-replica routing, and transparent SQL performance tuning (`EXPLAIN ANALYZE`).

## Decision
Use **PostgreSQL** with **Kysely** as a type-safe SQL query builder and explicit versioned migrations in `packages/db/src/migrations/`.

## Trade-offs
- **Pros:** Zero hidden N+1 queries, 1:1 correspondence with raw SQL, full TypeScript type safety derived from `schema.ts`, native support for Postgres features (`RETURNING *`, row-value cursor comparisons, `set_config` for RLS, `ts_rank_cd`, `pgvector`).
- **Cons:** Slightly more boilerplate than Prisma; schema TypeScript types must be kept in sync with migrations.
