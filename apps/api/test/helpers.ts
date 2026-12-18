import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb } from "@recall/db";
import { sql } from "kysely";
import { type AppOptions, buildApp } from "../src/app.js";

const TEST_STORAGE_DIR = fileURLToPath(
	new URL("../../../.storage-test", import.meta.url),
);

export async function createTestApp(
	overrides: Partial<Omit<AppOptions, "db">> = {},
) {
	const dbUrl =
		process.env.TEST_DATABASE_URL ??
		"postgres://test:test@localhost:5433/recall_test";
	const db = createDb(dbUrl);
	const app = await buildApp({
		db,
		logLevel: "silent",
		localStorageDir: TEST_STORAGE_DIR,
		...overrides,
	});

	return {
		app,
		db,
		async reset() {
			await app.jobs.drain();
			await sql`
				TRUNCATE
					webhook_deliveries,
					webhooks,
					outbox_events,
					usage_events,
					chat_messages,
					chat_sessions,
					document_chunks,
					documents,
					workspaces,
					api_keys,
					refresh_tokens,
					memberships,
					users,
					organizations
				CASCADE
			`.execute(db);
		},
		async close() {
			await app.close();
			await db.destroy();
			rmSync(TEST_STORAGE_DIR, { recursive: true, force: true });
		},
	};
}
