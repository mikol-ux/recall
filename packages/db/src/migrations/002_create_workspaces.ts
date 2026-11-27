import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<any>): Promise<void> {
	await db.schema
		.createTable("workspaces")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("organization_id", "uuid", (col) =>
			col.notNull().references("organizations.id").onDelete("cascade"),
		)
		.addColumn("name", "text", (col) => col.notNull())
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.execute();
	await db.schema
		.createIndex("workspaces_organization_id_idx")
		.on("workspaces")
		.column("organization_id")
		.execute();
}
export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.dropTable("workspaces").execute();
}
