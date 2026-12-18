# ADR-005: Hybrid Search (FTS + Vector) and Workspace Semantic Cache

## Context
Pure vector search struggles with exact identifiers (error codes, SKUs, acronyms), while pure keyword search misses conceptual paraphrases. Meanwhile, repeated team questions against the same docs waste LLM latency and tokens.

## Decision
1. **Hybrid Retrieval:** Combine PostgreSQL `tsvector` GIN full-text ranking (`0.35` weight) with vector cosine similarity (`0.65` weight) over `document_chunks`.
2. **Semantic Cache:** Cache recent single-turn RAG Q&A embeddings per workspace in Redis/memory; serve cached answers when cosine similarity >= `0.94`, and invalidate the workspace cache whenever any document in that workspace is ingested, updated, or deleted.

## Trade-offs
- **Pros:** High retrieval recall across both keyword and semantic queries; sub-20ms cache hits for repeat questions with zero LLM token cost.
- **Cons:** Semantic cache threshold (`0.94`) must be tuned carefully to avoid false positives on subtly different questions.
