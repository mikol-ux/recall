import type {
	ColumnType,
	Generated,
	Insertable,
	JSONColumnType,
	Selectable,
	Updateable,
} from "kysely";

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<
	Date | null,
	Date | string | null | undefined,
	Date | string | null
>;

export type MembershipRole = "owner" | "admin" | "member";
export type DocumentStatus = "pending" | "processing" | "ready" | "failed";
export type OutboxStatus = "pending" | "processed" | "failed";
export type WebhookDeliveryStatus = "pending" | "delivered" | "failed";

export interface OrganizationsTable {
	id: Generated<string>;
	name: string;
	slug: string;
	daily_token_quota: Generated<number>;
	created_at: Timestamp;
}

export interface UsersTable {
	id: Generated<string>;
	email: string;
	name: string;
	password_hash: string;
	created_at: Timestamp;
}

export interface MembershipsTable {
	organization_id: string;
	user_id: string;
	role: MembershipRole;
	created_at: Timestamp;
}

export interface RefreshTokensTable {
	id: Generated<string>;
	user_id: string;
	token_hash: string;
	family_id: string;
	expires_at: ColumnType<Date, Date | string, Date | string>;
	revoked_at: NullableTimestamp;
	created_at: Timestamp;
}

export interface ApiKeysTable {
	id: Generated<string>;
	organization_id: string;
	created_by_user_id: string | null;
	name: string;
	key_prefix: string;
	key_hash: string;
	role: Generated<MembershipRole>;
	last_used_at: NullableTimestamp;
	revoked_at: NullableTimestamp;
	created_at: Timestamp;
}

export interface WorkspacesTable {
	id: Generated<string>;
	organization_id: string;
	name: string;
	created_at: Timestamp;
}

export interface DocumentsTable {
	id: Generated<string>;
	workspace_id: string;
	title: string;
	status: Generated<DocumentStatus>;
	content: Generated<string>;
	storage_key: string | null;
	mime_type: Generated<string>;
	size_bytes: Generated<number>;
	error_message: string | null;
	created_at: Timestamp;
	lastupdated: Timestamp;
}

export interface DocumentChunksTable {
	id: Generated<string>;
	document_id: string;
	workspace_id: string;
	organization_id: string;
	chunk_index: number;
	content: string;
	token_count: Generated<number>;
	embedding: number[];
	created_at: Timestamp;
}

export interface ChatSessionsTable {
	id: Generated<string>;
	workspace_id: string;
	organization_id: string;
	user_id: string | null;
	title: Generated<string>;
	created_at: Timestamp;
	updated_at: Timestamp;
}

export interface CitationItem {
	index: number;
	chunkId: string;
	documentId: string;
	documentTitle: string;
	score: number;
	excerpt: string;
}

export interface ChatMessagesTable {
	id: Generated<string>;
	session_id: string;
	role: "user" | "assistant";
	content: string;
	citations: JSONColumnType<CitationItem[]>;
	model: string | null;
	prompt_tokens: Generated<number>;
	completion_tokens: Generated<number>;
	estimated_cost_usd: Generated<number>;
	created_at: Timestamp;
}

export interface UsageEventsTable {
	id: Generated<string>;
	organization_id: string;
	workspace_id: string | null;
	event_type: string;
	model: string;
	prompt_tokens: Generated<number>;
	completion_tokens: Generated<number>;
	cost_usd: Generated<number>;
	created_at: Timestamp;
}

export interface OutboxEventsTable {
	id: Generated<string>;
	aggregate_type: string;
	aggregate_id: string;
	event_type: string;
	payload: JSONColumnType<Record<string, unknown>>;
	status: Generated<OutboxStatus>;
	attempts: Generated<number>;
	last_error: string | null;
	created_at: Timestamp;
	processed_at: NullableTimestamp;
}

export interface WebhooksTable {
	id: Generated<string>;
	organization_id: string;
	url: string;
	secret: string;
	events: string[];
	active: Generated<boolean>;
	created_at: Timestamp;
}

export interface WebhookDeliveriesTable {
	id: Generated<string>;
	webhook_id: string;
	organization_id: string;
	event_type: string;
	payload: JSONColumnType<Record<string, unknown>>;
	status: Generated<WebhookDeliveryStatus>;
	attempts: Generated<number>;
	response_status: number | null;
	response_body: string | null;
	last_error: string | null;
	next_retry_at: NullableTimestamp;
	delivered_at: NullableTimestamp;
	created_at: Timestamp;
}

export interface DB {
	organizations: OrganizationsTable;
	users: UsersTable;
	memberships: MembershipsTable;
	refresh_tokens: RefreshTokensTable;
	api_keys: ApiKeysTable;
	workspaces: WorkspacesTable;
	documents: DocumentsTable;
	document_chunks: DocumentChunksTable;
	chat_sessions: ChatSessionsTable;
	chat_messages: ChatMessagesTable;
	usage_events: UsageEventsTable;
	outbox_events: OutboxEventsTable;
	webhooks: WebhooksTable;
	webhook_deliveries: WebhookDeliveriesTable;
}

export type Organization = Selectable<OrganizationsTable>;
export type NewOrganization = Insertable<OrganizationsTable>;
export type Workspace = Selectable<WorkspacesTable>;
export type Document = Selectable<DocumentsTable>;
export type DocumentUpdate = Updateable<DocumentsTable>;
