import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<any>): Promise<void> {
	await db.schema
		.createTable("webhooks")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("organization_id", "uuid", (col) =>
			col.notNull().references("organizations.id").onDelete("cascade"),
		)
		.addColumn("url", "text", (col) => col.notNull())
		.addColumn("secret", "text", (col) => col.notNull())
		.addColumn("events", sql`text[]`, (col) => col.notNull())
		.addColumn("active", "boolean", (col) => col.notNull().defaultTo(true))
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.execute();

	await db.schema
		.createIndex("webhooks_organization_id_idx")
		.on("webhooks")
		.column("organization_id")
		.execute();

	await db.schema
		.createTable("webhook_deliveries")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("webhook_id", "uuid", (col) =>
			col.notNull().references("webhooks.id").onDelete("cascade"),
		)
		.addColumn("organization_id", "uuid", (col) =>
			col.notNull().references("organizations.id").onDelete("cascade"),
		)
		.addColumn("event_type", "text", (col) => col.notNull())
		.addColumn("payload", "jsonb", (col) => col.notNull())
		.addColumn("status", "text", (col) =>
			col
				.notNull()
				.defaultTo("pending")
				.check(sql`status in ('pending', 'delivered', 'failed')`),
		)
		.addColumn("attempts", "integer", (col) => col.notNull().defaultTo(0))
		.addColumn("response_status", "integer")
		.addColumn("response_body", "text")
		.addColumn("last_error", "text")
		.addColumn("next_retry_at", "timestamptz")
		.addColumn("delivered_at", "timestamptz")
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.execute();

	await db.schema
		.createIndex("webhook_deliveries_webhook_created_idx")
		.on("webhook_deliveries")
		.columns(["webhook_id", "created_at desc"])
		.execute();
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.dropTable("webhook_deliveries").execute();
	await db.schema.dropTable("webhooks").execute();
}
