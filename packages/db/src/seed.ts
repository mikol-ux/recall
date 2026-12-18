import { sql } from "kysely";
import { createDb } from "./client.js";
import { loadEnv } from "./env.js";

/**
 * Seeds N documents across 10 workspaces for benchmarking indexes & pagination.
 * Usage: npm run db:seed -- 100000
 */
loadEnv();
const total = Number(process.argv[2] ?? 50_000);
const db = createDb(process.env.DATABASE_URL!);

try {
	const org = await db
		.insertInto("organizations")
		.values({ name: "Seed Org", slug: `seed-${Date.now()}` })
		.returning("id")
		.executeTakeFirstOrThrow();

	const workspaces = await db
		.insertInto("workspaces")
		.values(
			Array.from({ length: 10 }, (_, i) => ({
				organization_id: org.id,
				name: `Workspace ${i + 1}`,
			})),
		)
		.returning("id")
		.execute();

	const ids = workspaces.map((w) => w.id);
	console.log(`Seeding ${total} documents across ${ids.length} workspaces...`);
	const started = Date.now();

	await sql`
		INSERT INTO documents (workspace_id, title, content, status, created_at)
		SELECT
			(${sql.val(ids)}::uuid[])[1 + (g % ${ids.length})],
			'Document ' || g,
			'Distributed systems, caching, Postgres indexing, and RAG retrieval notes for record #' || g,
			(ARRAY['pending','processing','ready','failed'])[1 + (g % 4)],
			now() - (g || ' seconds')::interval
		FROM generate_series(1, ${total}) AS g
	`.execute(db);

	await sql`ANALYZE documents`.execute(db);
	console.log(
		`Done in ${((Date.now() - started) / 1000).toFixed(1)}s. Sample workspaceId: ${ids[0]}`,
	);
} finally {
	await db.destroy();
}
