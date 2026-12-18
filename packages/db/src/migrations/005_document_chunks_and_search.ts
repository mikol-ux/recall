import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<any>): Promise<void> {
	// Enable pgvector automatically when running on pgvector-enabled Postgres (Docker/prod)
	await sql`
		DO $$
		BEGIN
			CREATE EXTENSION IF NOT EXISTS vector;
		EXCEPTION WHEN OTHERS THEN
			-- Running on standard/embedded Postgres without pgvector installed; fallback uses float8[]
			NULL;
		END $$;
	`.execute(db);

	// Full-text search generated tsvector + GIN index on documents
	await sql`
		ALTER TABLE documents
		ADD COLUMN search_vector tsvector
		GENERATED ALWAYS AS (
			setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
			setweight(to_tsvector('english', coalesce(content, '')), 'B')
		) STORED
	`.execute(db);

	await sql`
		CREATE INDEX documents_search_vector_gin_idx
		ON documents USING GIN (search_vector)
	`.execute(db);

	// Partial index for fast failed-document troubleshooting queries
	await sql`
		CREATE INDEX documents_failed_status_idx
		ON documents (workspace_id, created_at DESC)
		WHERE status = 'failed'
	`.execute(db);

	// Chunk storage for RAG (supports both full-text + vector cosine hybrid search)
	await db.schema
		.createTable("document_chunks")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("document_id", "uuid", (col) =>
			col.notNull().references("documents.id").onDelete("cascade"),
		)
		.addColumn("workspace_id", "uuid", (col) =>
			col.notNull().references("workspaces.id").onDelete("cascade"),
		)
		.addColumn("organization_id", "uuid", (col) =>
			col.notNull().references("organizations.id").onDelete("cascade"),
		)
		.addColumn("chunk_index", "integer", (col) => col.notNull())
		.addColumn("content", "text", (col) => col.notNull())
		.addColumn("token_count", "integer", (col) => col.notNull().defaultTo(0))
		.addColumn("embedding", sql`double precision[]`, (col) => col.notNull())
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.addUniqueConstraint("document_chunks_doc_idx_uniq", [
			"document_id",
			"chunk_index",
		])
		.execute();

	await sql`
		ALTER TABLE document_chunks
		ADD COLUMN search_vector tsvector
		GENERATED ALWAYS AS (to_tsvector('english', coalesce(content, ''))) STORED
	`.execute(db);

	await sql`
		CREATE INDEX document_chunks_search_gin_idx
		ON document_chunks USING GIN (search_vector)
	`.execute(db);

	await db.schema
		.createIndex("document_chunks_workspace_idx")
		.on("document_chunks")
		.columns(["workspace_id", "document_id"])
		.execute();
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.dropTable("document_chunks").execute();
	await sql`DROP INDEX IF EXISTS documents_failed_status_idx`.execute(db);
	await sql`DROP INDEX IF EXISTS documents_search_vector_gin_idx`.execute(db);
	await sql`ALTER TABLE documents DROP COLUMN IF EXISTS search_vector`.execute(
		db,
	);
}
