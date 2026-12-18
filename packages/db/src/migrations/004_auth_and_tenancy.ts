import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<any>): Promise<void> {
	await db.schema
		.createTable("users")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("email", "text", (col) => col.notNull().unique())
		.addColumn("name", "text", (col) => col.notNull())
		.addColumn("password_hash", "text", (col) => col.notNull())
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.execute();

	await db.schema
		.createTable("memberships")
		.addColumn("organization_id", "uuid", (col) =>
			col.notNull().references("organizations.id").onDelete("cascade"),
		)
		.addColumn("user_id", "uuid", (col) =>
			col.notNull().references("users.id").onDelete("cascade"),
		)
		.addColumn("role", "text", (col) =>
			col.notNull().check(sql`role in ('owner', 'admin', 'member')`),
		)
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.addPrimaryKeyConstraint("memberships_pk", ["organization_id", "user_id"])
		.execute();

	await db.schema
		.createIndex("memberships_user_id_idx")
		.on("memberships")
		.column("user_id")
		.execute();

	await db.schema
		.createTable("refresh_tokens")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("user_id", "uuid", (col) =>
			col.notNull().references("users.id").onDelete("cascade"),
		)
		.addColumn("token_hash", "text", (col) => col.notNull().unique())
		.addColumn("family_id", "uuid", (col) => col.notNull())
		.addColumn("expires_at", "timestamptz", (col) => col.notNull())
		.addColumn("revoked_at", "timestamptz")
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.execute();

	await db.schema
		.createIndex("refresh_tokens_user_id_idx")
		.on("refresh_tokens")
		.column("user_id")
		.execute();

	await db.schema
		.createIndex("refresh_tokens_family_id_idx")
		.on("refresh_tokens")
		.column("family_id")
		.execute();

	await db.schema
		.createTable("api_keys")
		.addColumn("id", "uuid", (col) =>
			col.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("organization_id", "uuid", (col) =>
			col.notNull().references("organizations.id").onDelete("cascade"),
		)
		.addColumn("created_by_user_id", "uuid", (col) =>
			col.references("users.id").onDelete("set null"),
		)
		.addColumn("name", "text", (col) => col.notNull())
		.addColumn("key_prefix", "text", (col) => col.notNull())
		.addColumn("key_hash", "text", (col) => col.notNull().unique())
		.addColumn("role", "text", (col) =>
			col
				.notNull()
				.defaultTo("member")
				.check(sql`role in ('owner', 'admin', 'member')`),
		)
		.addColumn("last_used_at", "timestamptz")
		.addColumn("revoked_at", "timestamptz")
		.addColumn("created_at", "timestamptz", (col) =>
			col.notNull().defaultTo(sql`now()`),
		)
		.execute();

	await db.schema
		.createIndex("api_keys_organization_id_idx")
		.on("api_keys")
		.column("organization_id")
		.execute();

	// Add tenant quota and document ingestion metadata
	await db.schema
		.alterTable("organizations")
		.addColumn("daily_token_quota", "integer", (col) =>
			col.notNull().defaultTo(100_000),
		)
		.execute();

	await db.schema
		.alterTable("documents")
		.addColumn("storage_key", "text")
		.addColumn("mime_type", "text", (col) =>
			col.notNull().defaultTo("text/plain"),
		)
		.addColumn("size_bytes", "integer", (col) => col.notNull().defaultTo(0))
		.addColumn("error_message", "text")
		.execute();

	// Enable Postgres Row-Level Security policies for defense-in-depth tenant isolation
	await sql`ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY`.execute(db);
	await sql`
		CREATE POLICY workspaces_tenant_isolation ON workspaces
		USING (
			current_setting('app.current_org_id', true) IS NULL
			OR current_setting('app.current_org_id', true) = ''
			OR organization_id::text = current_setting('app.current_org_id', true)
		)
	`.execute(db);

	await sql`ALTER TABLE documents ENABLE ROW LEVEL SECURITY`.execute(db);
	await sql`
		CREATE POLICY documents_tenant_isolation ON documents
		USING (
			current_setting('app.current_org_id', true) IS NULL
			OR current_setting('app.current_org_id', true) = ''
			OR workspace_id IN (
				SELECT id FROM workspaces
				WHERE organization_id::text = current_setting('app.current_org_id', true)
			)
		)
	`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
	await sql`DROP POLICY IF EXISTS documents_tenant_isolation ON documents`.execute(
		db,
	);
	await sql`ALTER TABLE documents DISABLE ROW LEVEL SECURITY`.execute(db);
	await sql`DROP POLICY IF EXISTS workspaces_tenant_isolation ON workspaces`.execute(
		db,
	);
	await sql`ALTER TABLE workspaces DISABLE ROW LEVEL SECURITY`.execute(db);

	await db.schema
		.alterTable("documents")
		.dropColumn("error_message")
		.dropColumn("size_bytes")
		.dropColumn("mime_type")
		.dropColumn("storage_key")
		.execute();
	await db.schema
		.alterTable("organizations")
		.dropColumn("daily_token_quota")
		.execute();
	await db.schema.dropTable("api_keys").execute();
	await db.schema.dropTable("refresh_tokens").execute();
	await db.schema.dropTable("memberships").execute();
	await db.schema.dropTable("users").execute();
}
