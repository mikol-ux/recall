import type { ColumnType, Generated } from "kysely";
import { z } from "zod";

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export interface OrganizationsTable {
	id: Generated<string>;
	name: string;
	slug: string;
	created_at: Timestamp;
}

export interface WorkspacesTable {
	id: Generated<string>;
	organization_id: string;
	name: string;
	created_at: Timestamp;
}
export type DocumentStatus = "pending" | "processing" | "ready" | "failed";

export interface DocumentsTable {
	id: Generated<string>;
	workspace_id: string;
	title: string;
	status: Generated<DocumentStatus>;
	content: Generated<string>;
	created_at: Timestamp;
	lastupdated: Timestamp;
}

/**
 * Define your database table interfaces here as you write migrations.
 * Kysely uses this `DB` interface to type-check your SQL queries.
 */
export interface DB {
	organizations: OrganizationsTable;
	workspaces: WorkspacesTable;
	documents: DocumentsTable;
}
