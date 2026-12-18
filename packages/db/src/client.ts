import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import type { DB } from "./schema.js";

export function createDb(connectionString: string, maxConnections = 10): Kysely<DB> {
	const pool = new pg.Pool({
		connectionString,
		max: maxConnections,
		idleTimeoutMillis: 30_000,
		connectionTimeoutMillis: 5_000,
	});
	return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}

export interface DatabaseCluster {
	primary: Kysely<DB>;
	replica: Kysely<DB>;
	destroy(): Promise<void>;
}

/**
 * Supports read/write splitting when DATABASE_REPLICA_URL is configured (Milestone 10).
 * Falls back to using primary for reads when no replica is configured.
 */
export function createDbCluster(
	primaryUrl: string,
	replicaUrl?: string,
): DatabaseCluster {
	const primary = createDb(primaryUrl, 10);
	const replica = replicaUrl ? createDb(replicaUrl, 15) : primary;
	return {
		primary,
		replica,
		async destroy() {
			if (replica !== primary) {
				await replica.destroy();
			}
			await primary.destroy();
		},
	};
}

/**
 * Runs a callback inside a transaction with Postgres `app.current_org_id` set
 * so Row-Level Security policies enforce tenant isolation at the DB layer.
 */
export async function withTenantContext<T>(
	db: Kysely<DB>,
	organizationId: string,
	fn: (trx: Transaction<DB>) => Promise<T>,
): Promise<T> {
	return db.transaction().execute(async (trx) => {
		await sql`SELECT set_config('app.current_org_id', ${organizationId}, true)`.execute(
			trx,
		);
		return fn(trx);
	});
}
