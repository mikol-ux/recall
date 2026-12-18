# Scaling Recall to 10M Users Across 3 Regions

Capstone architecture design document for **Recall**, grounded in the implementation in this repository.

---

## 1. Requirements & SLOs

### Functional Scope
- Multi-tenant organizations, workspaces, RBAC, JWT + API key auth
- Document ingestion pipeline (PDF/Markdown/text -> chunk -> embed -> index)
- Hybrid RAG chat with streaming SSE answers and citations
- Real-time document status and workspace presence via WebSockets
- Signed webhooks with retries and delivery logs

### Non-Functional Targets (SLOs)
| Metric | Target |
|---|---|
| Availability (core API) | 99.95% (~21.6 min/month error budget) |
| Cached read latency (p95) | < 30 ms |
| Hybrid search latency (p95) | < 150 ms |
| RAG Time-To-First-Token (TTFT, p95) | < 800 ms |
| Ingestion end-to-end (10-page doc, p95) | < 15 s |
| Cross-tenant data leakage | 0 (strict isolation + RLS) |

---

## 2. Capacity Estimation (Back-of-the-Envelope)

Assumptions at **10M total users** across **200K organizations**:
- **DAU:** 2M daily active users (~20% of total)
- **Peak concurrency:** ~250K concurrent WebSocket connections globally (~85K per region)
- **API read/write traffic:**
  - Avg 30 API calls/DAU/day = 60M req/day ≈ 700 RPS average, **~4,000 RPS peak**
  - Read:Write ratio ≈ 10:1
- **Document ingestion:**
  - 500K documents uploaded/day ≈ 6 docs/sec average, **~40 docs/sec peak**
  - Avg 20 KB text / doc -> 10 GB/day raw text, ~15 chunks/doc = 7.5M chunks/day
  - 1 year of chunks: ~2.7B chunks. With 1536-dim `float16` (halfvec) embeddings (~3 KB/chunk) + text (~1 KB): **~11 TB/year** of vector + chunk storage.
- **RAG chat queries:**
  - 5M questions/day ≈ 60 QPS average, **~350 QPS peak**
  - Semantic cache hit rate ~25% -> ~260 peak LLM calls/sec globally.

---

## 3. High-Level Multi-Region Architecture

Deploy across **3 active regions**: `us-east`, `eu-west`, and `ap-southeast`.

```mermaid
flowchart TB
    Users["Global Users"] --> GeoDNS["GeoDNS / Anycast Edge + WAF + CDN"]
    GeoDNS --> US["us-east Region (Home for US Tenants)"]
    GeoDNS --> EU["eu-west Region (Home for EU Tenants / GDPR)"]
    GeoDNS --> AP["ap-southeast Region (Home for APAC Tenants)"]

    subgraph Region["Per-Region Cell Architecture"]
        LB["L7 Load Balancer / Envoy"] --> API["Stateless API Fleet (Auto-scaled)"]
        API --> PGB["PgBouncer"]
        PGB --> PGShard["Sharded Postgres Primary + Read Replicas"]
        API --> Redis["Redis Cluster (Cache, Lua Rate Limit, Pub/Sub)"]
        API --> S3["Regional Object Storage (S3)"]
        API --> Kafka["Redpanda / Kafka Event Bus"]
        Kafka --> Workers["Ingestion & Webhook Worker Fleet"]
        Workers --> VecDB["Dedicated Vector Index / Sharded pgvector"]
        Workers --> LLM["LLM Router (Primary + Fallback + Circuit Breaker)"]
        API --> LLM
    end
```

### Data Residency & Tenant Pinning ("Cell" Architecture)
Rather than active-active multi-master writes (which suffer from cross-ocean write latency and conflict resolution), **pin each Organization to a home region** (`us-east`, `eu-west`, or `ap-southeast`):
- A tiny **global routing directory** (replicated read-only to edge workers / Cloudflare Workers) maps `org_slug` / `org_id` -> `home_region`.
- All writes, document storage, embeddings, and LLM calls for EU tenants stay strictly inside `eu-west` (GDPR compliance by design).
- Each region is further divided into **cells** (e.g., 50K orgs per cell) to bound blast radius.

---

## 4. Database & Vector Sharding Strategy

At 2.7B chunks/year (~11 TB), a single Postgres instance hits vertical limits on RAM, VACUUM, and HNSW index build times.

1. **Tenant-Keyed Sharding (`organization_id`):**
   - Shard `workspaces`, `documents`, `document_chunks`, `chat_sessions`, and `usage_events` by `hash(organization_id)` across Citus / application-level Postgres shards.
   - Because 99% of queries are scoped to a single tenant, every query hits **exactly one shard** (no distributed joins!).
   - **Noisy-neighbor / Whale isolation:** Huge enterprise orgs (>1M docs) are migrated onto dedicated shards via logical replication without downtime.
2. **Vector Search Tiering:**
   - Use `halfvec` (float16) or binary quantization + HNSW indexes in `pgvector` up to ~50M vectors per shard.
   - Beyond that, offload vector search to a dedicated sharded vector engine (Qdrant / Turbopuffer) partitioned by `organization_id`, keeping Postgres as the source of truth for metadata and permissions.
3. **Read Replicas & Connection Pooling:**
   - Every shard runs behind **PgBouncer in transaction pooling mode** (converting 10K API connections into ~200 Postgres backends).
   - Route read-heavy listing, search, and usage analytics to read replicas (`dbRead`). Handle read-your-writes consistency for newly created documents by routing reads within 2 seconds of a write (or via a session token LSN) to primary.

---

## 5. Event Streaming & Ingestion Pipeline at Scale

Replace Redis/BullMQ at 10M scale with **Kafka / Redpanda** partitioned by `organization_id`:
- Topics: `documents.uploaded`, `documents.processed`, `webhooks.outbound`, `usage.events`.
- **Fair queuing:** Prevent one tenant uploading 100K PDFs from starving everyone else by using per-tenant concurrency caps and separate priority topics (`ingestion.interactive` vs `ingestion.bulk`).
- **Transactional Outbox + Debezium CDC:** Instead of polling `outbox_events`, stream outbox inserts directly from the Postgres WAL into Kafka with sub-second latency.
- **Dead-Letter Queues (DLQ):** Poison PDFs or permanently failing webhook URLs move to a DLQ after exponential backoff with alerting and one-click replay.

---

## 6. Real-Time WebSockets at 250K Concurrent Connections

- Separate the stateful **WebSocket Gateway** fleet from stateless REST API pods so API deploys don't drop 250K connections simultaneously.
- Use Redis Cluster sharded pub/sub (`SPUBLISH` / `SSUBSCRIBE`) keyed by `workspace_id` so each gateway node only receives messages for workspaces with active local subscribers (avoiding O(N) broadcast amplification).
- Implement client jittered exponential backoff on reconnect so a gateway restart doesn't trigger a thundering herd.

---

## 7. Failure Modes & Resilience Playbook

| Failure Scenario | Blast Radius | Automated Mitigation |
|---|---|---|
| OpenAI / Anthropic outage or 429 storm | Chat & new embeddings | Per-provider `CircuitBreaker` trips open -> automatic failover to secondary LLM provider / self-hosted vLLM; ingestion jobs stay queued in Kafka without data loss |
| Redis cluster degradation | Cache & rate limit | Cache fails open to read replicas (with protective concurrency limiter); in-memory per-pod fallback rate limiter engages |
| Postgres read replica lags or dies | Read endpoints | Health check removes lagged replica (>500ms lag) from pool; reads gracefully fall back to primary |
| Single regional cell outage | Tenants in that cell | Automated failover to cross-AZ synchronous standby (RPO = 0, RTO < 60s); cross-region async backups for disaster recovery (RPO < 5 min) |
| Webhook receiver outage | Tenant integrations | Exponential backoff up to 24h, circuit-break consistently failing endpoints (>100 consecutive failures), notify tenant admins |

---

## 8. Cost Model & Optimization Levers

At 5M RAG questions/day (~150M/month):
- **Biggest cost driver is LLM tokens**, not compute or Postgres:
  - Avg 2,500 prompt + 400 completion tokens on a small frontier model (~$0.15/1M in, $0.60/1M out) ≈ **$0.0006/query** -> **~$90K/month** raw.
- **Cost levers built into Recall:**
  1. **Semantic caching (~25% hit rate):** saves ~$22K/month directly.
  2. **Prompt prefix caching & context budgeting:** cap retrieved context tokens (3,000 tokens max) instead of stuffing entire documents.
  3. **Model tiering:** route simple factual lookups to small models / self-hosted vLLM on spot GPUs, reserving flagship models for complex synthesis.
  4. **Per-tenant daily token quotas:** hard cap prevents runaway scripts or abusive API keys from generating surprise bills.
