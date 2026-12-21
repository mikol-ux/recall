# Contributing to Recall

Thank you for your interest in contributing to **Recall**! Whether you're fixing a bug, adding an integration, improving docs, or refining performance, your contributions are welcome.

## Development Setup

Requirements: **Node.js 24+** (no Docker required for local dev or tests).

```bash
git clone https://github.com/mikol-ux/recall.git
cd recall
npm install
cp .env.example .env
```

Run the stack locally:
```bash
npm run db:start      # Terminal 1: starts embedded PostgreSQL on :5432
npm run db:migrate    # Terminal 2: applies migrations 001..007
npm run dev           # Starts Fastify API on http://localhost:3000 (/docs for Swagger UI)
```

## Running Checks

Before opening a pull request, make sure type-checking and all test suites pass:

```bash
npm run typecheck
npm run test:all
```

## Pull Request Guidelines

1. Fork the repository and create a descriptive branch (`feat/...`, `fix/...`, `docs/...`).
2. Keep PRs focused on a single concern.
3. Add or update unit/integration tests for any behavioral change.
4. For significant architectural changes (database indexing, storage, protocols, security), include a short Architecture Decision Record in `docs/adr/`.
5. Use clear, conventional commit messages (`feat:`, `fix:`, `docs:`, `chore:`, `test:`).
