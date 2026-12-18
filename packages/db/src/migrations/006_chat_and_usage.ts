import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<any>): Promise<void> {
	await db.schema
		.createTable("chat_sessions")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("workspace_id", "uuid", (col) =>
			col.notNull().references("workspaces.id").onDelete("cascade"),
		)
		.addColumn("organization_id", "uuid", (col) =>
			col.notNull().references("organizations.id").onDelete("cascade"),
		)
		.addColumn("user_id", "uuid", (col) =>
			col.references("users.id").onDelete("set null"),
		)
		.addColumn("title", "text", (col) => col.notNull().defaultTo("New Chat"))
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.addColumn("updated_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.execute();

	await db.schema
		.createIndex("chat_sessions_workspace_idx")
		.on("chat_sessions")
		.columns(["workspace_id", "created_at desc"])
		.execute();

	await db.schema
		.createTable("chat_messages")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("session_id", "uuid", (col) =>
			col.notNull().references("chat_sessions.id").onDelete("cascade"),
		)
		.addColumn("role", "text", (col) =>
			col.notNull().check(sql`role in ('user', 'assistant')`),
		)
		.addColumn("content", "text", (col) => col.notNull())
		.addColumn("citations", "jsonb", (col) =>
			col.notNull().defaultTo(sql`'[]'::jsonb`),
		)
		.addColumn("model", "text")
		.addColumn("prompt_tokens", "integer", (col) => col.notNull().defaultTo(0))
		.addColumn("completion_tokens", "integer", (col) =>
			col.notNull().defaultTo(0),
		)
		.addColumn("estimated_cost_usd", "double precision", (col) =>
			col.notNull().defaultTo(0),
		)
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.execute();

	await db.schema
		.createIndex("chat_messages_session_idx")
		.on("chat_messages")
		.columns(["session_id", "created_at asc"])
		.execute();

	await db.schema
		.createTable("usage_events")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("organization_id", "uuid", (col) =>
			col.notNull().references("organizations.id").onDelete("cascade"),
		)
		.addColumn("workspace_id", "uuid", (col) =>
			col.references("workspaces.id").onDelete("set null"),
		)
		.addColumn("event_type", "text", (col) => col.notNull())
		.addColumn("model", "text", (col) => col.notNull())
		.addColumn("prompt_tokens", "integer", (col) => col.notNull().defaultTo(0))
		.addColumn("completion_tokens", "integer", (col) =>
			col.notNull().defaultTo(0),
		)
		.addColumn("cost_usd", "double precision", (col) =>
			col.notNull().defaultTo(0),
		)
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.execute();

	await db.schema
		.createIndex("usage_events_org_created_idx")
		.on("usage_events")
		.columns(["organization_id", "created_at desc"])
		.execute();

	// Transactional outbox table for guaranteed at-least-once event publishing
	await db.schema
		.createTable("outbox_events")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("aggregate_type", "text", (col) => col.notNull())
		.addColumn("aggregate_id", "uuid", (col) => col.notNull())
		.addColumn("event_type", "text", (col) => col.notNull())
		.addColumn("payload", "jsonb", (col) => col.notNull())
		.addColumn("status", "text", (col) =>
			col
				.notNull()
				.defaultTo("pending")
				.check(sql`status in ('pending', 'processed', 'failed')`),
		)
		.addColumn("attempts", "integer", (col) => col.notNull().defaultTo(0))
		.addColumn("last_error", "text")
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.addColumn("processed_at", "timestamptz")
		.execute();

	await sql`
		CREATE INDEX outbox_events_pending_idx
		ON outbox_events (created_at ASC)
		WHERE status = 'pending'
	`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.dropTable("outbox_events").execute();
	await db.schema.dropTable("usage_events").execute();
	await db.schema.dropTable("chat_messages").execute();
	await db.schema.dropTable("chat_sessions").execute();
}
