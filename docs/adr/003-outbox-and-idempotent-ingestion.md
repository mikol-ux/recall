# ADR-003: Transactional Outbox and Idempotent Ingestion

## Context
When a document is created, the API must persist the row in Postgres and enqueue an async ingestion job in Redis/BullMQ. A crash or network partition between the DB commit and the Redis enqueue would leave a document stuck in `pending` forever; a worker crash mid-job could leave duplicate or partial chunks.

## Decision
1. **Transactional Outbox:** Insert the `documents` row and an `outbox_events` row (`status = 'pending'`) inside the **same Postgres transaction**. The worker periodically relays any stuck pending outbox events to BullMQ.
2. **Idempotent Chunk Replacement:** The ingestion worker deletes prior chunks for `document_id`, inserts new chunks, marks the document `ready`, and marks the outbox event `processed` inside a single atomic transaction.

## Trade-offs
- **Pros:** At-least-once delivery guarantee without distributed two-phase commits; retries never corrupt or duplicate chunks.
- **Cons:** Adds an extra table and periodic outbox relay query.
