import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<any>): Promise<void> {
	await db.schema
		.createTable("documents")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("workspace_id", "uuid", (col) =>
			col.notNull().references("workspaces.id").onDelete("cascade"),
		)
		.addColumn("title", "text", (col) => col.notNull())
		.addColumn("status", "text", (col) =>
			col
				.notNull()
				.defaultTo("pending")
				.check(sql`status in ('pending', 'processing', 'ready', 'failed')`),
		)
		.addColumn("content", "text", (col) => col.notNull().defaultTo(""))
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.addColumn("lastupdated", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.execute();

	await db.schema
		.createIndex("documents_workspace_created_idx")
		.on("documents")
		.columns(["workspace_id", "created_at desc", "id desc"])
		.execute();
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.dropTable("documents").execute();
}
