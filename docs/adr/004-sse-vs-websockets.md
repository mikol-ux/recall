# ADR-004: SSE for RAG Token Streaming, WebSockets for Collaboration

## Context
Recall needs two real-time experiences: (1) streaming LLM answer tokens for a single chat request, and (2) bidirectional workspace presence and live document status updates across all connected team members.

## Decision
- Use **Server-Sent Events (SSE)** (`POST /api/v1/workspaces/:id/chat` with `stream: true`) for LLM token streaming.
- Use **WebSockets + Redis Pub/Sub** (`GET /api/v1/workspaces/:id/ws`) for workspace presence and live `document.status` / `chat.message` fan-out across horizontally scaled API instances.

## Trade-offs
- **Pros:** SSE works cleanly over standard HTTP/1.1 & HTTP/2, plays nicely with auth headers and proxies (`X-Accel-Buffering: no`), and requires no connection state beyond the request. WebSockets + Redis Pub/Sub cleanly handle bidirectional heartbeats and multi-instance presence.
- **Cons:** Two real-time transport paths to maintain and configure in Nginx.
