import type { Kysely } from "kysely";
import {
	type Migration,
	type MigrationProvider,
	Migrator,
} from "kysely/migration";
import * as m001 from "./migrations/001_create_organizations.js";
import * as m002 from "./migrations/002_create_workspaces.js";
import * as m003 from "./migrations/003_create_documents.js";

const migrations: Record<string, Migration> = {
	"001_create_organizations": m001,
	"002_create_workspaces": m002,
	"003_create_documents": m003,
};

class StaticProvider implements MigrationProvider {
	async getMigrations() {
		return migrations;
	}
}

export async function migrateToLatest(db: Kysely<any>): Promise<void> {
	const migrator = new Migrator({ db, provider: new StaticProvider() });
	const { error, results } = await migrator.migrateToLatest();

	for (const r of results ?? []) {
		const icon = r.status === "Success" ? "✔" : "✖";
		console.log(`${icon} migration ${r.migrationName}: ${r.status}`);
	}
	if (error) throw error;
}
