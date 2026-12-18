# ADR-002: Keyset (Cursor) Pagination Over OFFSET Pagination

## Context
Document lists in active workspaces can grow to hundreds of thousands of rows while new documents are continuously ingested.

## Decision
Use **keyset cursor pagination** ordered by `(created_at DESC, id DESC)` backed by the composite index `documents_workspace_created_idx (workspace_id, created_at DESC, id DESC)`. Cursors encode Postgres microsecond-precision timestamps (`YYYY-MM-DD"T"HH24:MI:SS.US"Z"`) + UUID `id`.

## Trade-offs
- **Pros:** Constant `O(log N)` index seek performance regardless of page depth (page 1 and page 50,000 take the same time); no skipped or duplicate rows when new documents are inserted mid-scroll; immune to JS `Date` millisecond truncation bugs.
- **Cons:** Clients cannot jump arbitrarily to "page 47" without traversing cursors.
