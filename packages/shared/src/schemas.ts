import { z } from "zod";

export const MembershipRoleSchema = z.enum(["owner", "admin", "member"]);
export type MembershipRole = z.infer<typeof MembershipRoleSchema>;

export const DocumentStatusSchema = z.enum([
	"pending",
	"processing",
	"ready",
	"failed",
]);
export type DocumentStatus = z.infer<typeof DocumentStatusSchema>;

export const WebhookEventTypeSchema = z.enum([
	"document.uploaded",
	"document.processed",
	"document.failed",
]);
export type WebhookEventType = z.infer<typeof WebhookEventTypeSchema>;

export interface RealtimeEvent {
	type:
		| "document.status"
		| "presence.joined"
		| "presence.left"
		| "presence.state"
		| "chat.message";
	organizationId: string;
	workspaceId?: string;
	payload: Record<string, unknown>;
	timestamp: string;
}

export const QUEUE_NAMES = {
	INGESTION: "document-ingestion",
	WEBHOOKS: "webhook-delivery",
} as const;

export interface IngestionJobPayload {
	documentId: string;
	workspaceId: string;
	organizationId: string;
	storageKey?: string | null;
	attemptId?: string;
}

export interface WebhookJobPayload {
	deliveryId: string;
	webhookId: string;
	url: string;
	secret: string;
	eventType: WebhookEventType;
	payload: Record<string, unknown>;
}
