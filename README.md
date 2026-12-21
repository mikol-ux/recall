# Recall — Open-Source Multi-Tenant AI Knowledge Platform

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/mikol-ux/recall/actions/workflows/ci.yml/badge.svg)](https://github.com/mikol-ux/recall/actions/workflows/ci.yml)

A self-hostable, open-source TypeScript backend & system design platform where teams upload documents and chat with them using hybrid RAG, streaming SSE, real-time WebSockets, distributed rate limiting, signed webhooks, and full observability.

---

## Architecture

```mermaid
flowchart LR
    Client["Clients / API Users"] --> LB["Nginx Load Balancer"]
    LB --> API1["API Instance 1 (Fastify)"]
    LB --> API2["API Instance 2 (Fastify)"]
    API1 --> PGB["PgBouncer"]
    API2 --> PGB
    PGB --> PG[("PostgreSQL + pgvector")]
    API1 --> R[("Redis: Cache, Lua Rate Limit, Pub/Sub")]
    API2 --> R
    API1 --> S3[("MinIO / S3")]
    API1 --> Q["BullMQ Queues"]
    Q --> W["Worker: Ingestion, Webhooks, Outbox Relay"]
    W --> S3
    W --> LLM["LLM / Embeddings (OpenAI / Ollama / Local)"]
    W --> PG
    API1 --> LLM
    API1 --> Prom["Prometheus -> Grafana"]
    W --> Prom
```

## Implemented Capabilities (Milestones 1–12)

- **M1 — Core API & Data Modeling:** Fastify 5, Kysely + PostgreSQL, Zod validation, structured error handling, keyset cursor pagination (microsecond-safe), full-text `tsvector` GIN search, 100K+ row seed script.
- **M2 — Auth & Multi-Tenancy:** `scrypt` password hashing, short-lived HS256 JWTs, refresh token rotation with **reuse detection**, RBAC (`owner` / `admin` / `member`), scoped organization API keys (`X-API-Key`), Postgres Row-Level Security (RLS) policies + `withTenantContext`.
- **M3 — Containerization & Config:** Multi-stage `Dockerfile` (`api` & `worker` targets), Zod startup config validation, `/health` & `/ready` probes, graceful shutdown.
- **M4 — File Uploads & Async Ingestion:** Presigned S3/MinIO (and local fallback) uploads, transactional outbox (`outbox_events`), BullMQ background worker with idempotent transactional chunk replacement and outbox relay.
- **M5 — Hybrid RAG Chat with Streaming:** Recursive chunking, hybrid retrieval (`0.65` vector cosine + `0.35` Postgres `tsvector` FTS), context-window budgeting, inline citations, **Server-Sent Events (SSE)** token streaming, `CircuitBreaker` + automatic fallback LLM client, chat session history.
- **M6 — Caching & Rate Limiting:** Cache-aside layer with write invalidation, workspace **semantic cache** for repeat RAG queries, atomic **Redis Lua token-bucket rate limiter** (with in-memory fallback), per-tenant daily LLM token quotas.
- **M7 — Real-Time Collaboration:** WebSocket server (`/api/v1/workspaces/:workspaceId/ws`) with live workspace presence, document processing status updates, heartbeats, and multi-instance fan-out via Redis Pub/Sub behind Nginx.
- **M8 — Observability:** Structured Pino logs with `x-request-id` & `x-trace-id`, Prometheus `/metrics` (HTTP latency histograms, cache hit/miss counters, LLM token & USD cost per tenant, active WebSockets), provisioned Grafana dashboard.
- **M9 — Webhooks & Public API:** HMAC-SHA256 signed webhooks (`X-Recall-Signature`) with replay tolerance, exponential-backoff retries, delivery audit logs, versioned `/api/v1` routes, interactive **OpenAPI / Swagger UI at `/docs`**.
- **M10–M12 — Scale, Load Tests & Architecture Docs:** Read-replica DB cluster routing, PgBouncer pooling, Redpanda/Kafka compose profile, `k6` load tests ([load-tests/](file:///c:/Users/HomePC/projects/recall/load-tests)), 5 Architecture Decision Records ([docs/adr/](file:///c:/Users/HomePC/projects/recall/docs/adr)), and Capstone Scaling Design Doc ([docs/design.md](file:///c:/Users/HomePC/projects/recall/docs/design.md)).

---

## Quick Start (Local — No Docker Required)

```bash
npm install
npm run db:start      # Terminal 1: starts embedded PostgreSQL on port 5432
npm run db:migrate    # Terminal 2: runs migrations 001..007
npm run dev           # Starts API on http://localhost:3000 (Swagger UI at /docs)
npm run dev:web       # Terminal 3: starts React UI on http://localhost:5173
npm run test:all      # Runs all unit + real-Postgres integration tests
```

Without `OPENAI_API_KEY`, `REDIS_URL`, or `S3_ENDPOINT`, Recall automatically uses clean local adapters (deterministic feature-hash embeddings, grounded extractive RAG streaming, in-memory cache/rate limiter/event bus, and `.storage/` disk uploads) so every feature works end-to-end offline.

## Full Distributed Stack (Local Docker)

```bash
docker compose up --build
```
Starts Postgres (`pgvector/pgvector:pg17`), PgBouncer, Redis, MinIO, 2 API instances (`api-1`, `api-2`) behind **Nginx** on `http://localhost:8080`, dedicated BullMQ **Worker**, **Prometheus** (`:9090`), and **Grafana** (`:3001`, `admin`/`admin`). Add `--profile streaming` to also start Redpanda (Kafka-compatible).

## Self-Hosting on a Cloud VPS (Production + Auto-HTTPS)

Point a DNS `A` record (e.g. `api.yourdomain.com`) at your VPS, fill `.env` with strong secrets (`DOMAIN`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `MINIO_ROOT_PASSWORD`, `GRAFANA_PASSWORD`, `JWT_SECRET` 32+ chars, `CORS_ORIGINS`), and run:

```bash
docker compose -f docker-compose.prod.yml up -d --build
```
- **Caddy** handles automatic Let's Encrypt HTTPS/TLS, HTTP/3, load balancing across `api-1`/`api-2`, SSE flushing, and WebSockets (`wss://`), and blocks public access to `/metrics`.
- Postgres, PgBouncer, Redis (password-protected), MinIO, and Prometheus stay strictly on the private Docker `internal` network with zero public ports.
- Grafana binds to `127.0.0.1:3001` only — open it via SSH tunnel (`ssh -L 3001:localhost:3001 user@your-vps`).

---

## Monorepo Layout

```text
recall/
├─ apps/
│  ├─ api/               # Fastify HTTP + SSE + WebSocket + Swagger + Prometheus
│  ├─ web/               # React + Vite UI (Documents, Hybrid Search, SSE Chat, WebSockets, API Keys, Webhooks)
│  └─ worker/            # Dedicated BullMQ ingestion, webhook & outbox relay worker
├─ packages/
│  ├─ db/                # Kysely schema, migrations 001..007, read-replica cluster, seed
│  ├─ shared/            # AppError, scrypt/HMAC crypto, cursor pagination, circuit breaker, token bucket
│  └─ ai/                # Recursive chunker, embeddings, OpenAI/Ollama/local LLM streaming + fallback
├─ infra/
│  ├─ nginx/             # Load balancer config (least_conn, SSE & WebSocket proxying)
│  ├─ prometheus/        # Scrape configs for api-1, api-2, worker
│  └─ grafana/           # Provisioned datasource + Recall overview dashboard
├─ load-tests/           # k6 read-heavy and rate-limit spike scripts
└─ docs/
   ├─ adr/               # Architecture Decision Records (001–005)
   └─ design.md          # Capstone design doc: Scaling Recall to 10M Users Across 3 Regions
```

## Key API Endpoints (`/api/v1`)

| Domain | Endpoints |
|---|---|
| Health & Docs | `GET /health`, `GET /ready`, `GET /metrics`, `GET /docs` |
| Auth & API Keys | `POST /api/v1/auth/{signup,login,refresh,logout}`, `GET /api/v1/auth/me`, `POST/GET/DELETE /api/v1/organizations/:orgId/api-keys` |
| Organizations | `POST/GET /api/v1/organizations`, `GET /api/v1/organizations/:orgId`, `POST .../members`, `GET .../usage` |
| Workspaces | `POST/GET /api/v1/organizations/:orgId/workspaces`, `PATCH/DELETE /api/v1/workspaces/:workspaceId` |
| Documents | `POST/GET /api/v1/workspaces/:workspaceId/documents`, `POST .../upload-url`, `GET .../search?q=`, `POST /api/v1/documents/:id/ingest`, `GET/PATCH/DELETE /api/v1/documents/:id` |
| RAG Chat | `POST/GET /api/v1/workspaces/:workspaceId/chat/sessions`, `GET /api/v1/chat/sessions/:id/messages`, `POST /api/v1/workspaces/:workspaceId/chat` (JSON or SSE) |
| Webhooks | `POST/GET/DELETE /api/v1/organizations/:orgId/webhooks`, `GET .../webhooks/:id/deliveries` |
| Real-time | `GET /api/v1/workspaces/:workspaceId/ws` (WebSocket) |

---

## Contributing & Community

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup and PR guidelines, [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community standards, and [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## License

Released under the [MIT License](LICENSE).
