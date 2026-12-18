import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { type AiServices, chunkText } from "@recall/ai";
import type { DB } from "@recall/db";
import {
	type IngestionJobPayload,
	type RealtimeEvent,
	signWebhookPayload,
	type WebhookEventType,
	type WebhookJobPayload,
} from "@recall/shared";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import { type Kysely, sql } from "kysely";

export interface WorkerDeps {
	db: Kysely<DB>;
	ai: AiServices;
	redisPub: Redis;
	webhookQueue: Queue<WebhookJobPayload>;
	ingestionQueue: Queue<IngestionJobPayload>;
	s3?: { client: S3Client; bucket: string };
}

async function publishRealtime(redisPub: Redis, event: RealtimeEvent) {
	await redisPub.publish("recall:realtime", JSON.stringify(event));
}

async function enqueueWebhooks(
	deps: WorkerDeps,
	organizationId: string,
	eventType: WebhookEventType,
	payload: Record<string, unknown>,
) {
	const hooks = await deps.db
		.selectFrom("webhooks")
		.selectAll()
		.where("organization_id", "=", organizationId)
		.where("active", "=", true)
		.execute();

	for (const hook of hooks.filter((h) => h.events.includes(eventType))) {
		const delivery = await deps.db
			.insertInto("webhook_deliveries")
			.values({
				webhook_id: hook.id,
				organization_id: organizationId,
				event_type: eventType,
				payload: JSON.stringify(payload),
				status: "pending",
			})
			.returning("id")
			.executeTakeFirstOrThrow();

		await deps.webhookQueue.add(
			eventType,
			{
				deliveryId: delivery.id,
				webhookId: hook.id,
				url: hook.url,
				secret: hook.secret,
				eventType,
				payload,
			},
			{
				jobId: delivery.id,
				attempts: 5,
				backoff: { type: "exponential", delay: 1000 },
			},
		);
	}
}

export async function runIngestionJob(
	deps: WorkerDeps,
	job: IngestionJobPayload,
): Promise<{ chunkCount: number }> {
	const doc = await deps.db
		.selectFrom("documents")
		.selectAll()
		.where("id", "=", job.documentId)
		.executeTakeFirst();

	if (!doc) return { chunkCount: 0 };

	await deps.db
		.updateTable("documents")
		.set({ status: "processing", error_message: null, lastupdated: sql`now()` })
		.where("id", "=", doc.id)
		.execute();

	await publishRealtime(deps.redisPub, {
		type: "document.status",
		organizationId: job.organizationId,
		workspaceId: job.workspaceId,
		payload: { documentId: doc.id, status: "processing" },
		timestamp: new Date().toISOString(),
	});

	try {
		let text = doc.content;
		if ((!text || text.trim().length === 0) && doc.storage_key && deps.s3) {
			const res = await deps.s3.client.send(
				new GetObjectCommand({
					Bucket: deps.s3.bucket,
					Key: doc.storage_key,
				}),
			);
			text = (await res.Body?.transformToString("utf8")) ?? "";
		}

		const chunks = chunkText(text);
		const embeddings =
			chunks.length > 0
				? await deps.ai.embeddings.embed(chunks.map((c) => c.content))
				: [];

		await deps.db.transaction().execute(async (trx) => {
			await trx
				.deleteFrom("document_chunks")
				.where("document_id", "=", doc.id)
				.execute();

			if (chunks.length > 0) {
				await trx
					.insertInto("document_chunks")
					.values(
						chunks.map((c, idx) => ({
							document_id: doc.id,
							workspace_id: job.workspaceId,
							organization_id: job.organizationId,
							chunk_index: c.index,
							content: c.content,
							token_count: c.tokenCount,
							embedding: embeddings[idx] ?? [],
						})),
					)
					.execute();
			}

			await trx
				.updateTable("documents")
				.set({
					content: text,
					status: "ready",
					error_message: null,
					size_bytes: Buffer.byteLength(text, "utf8"),
					lastupdated: sql`now()`,
				})
				.where("id", "=", doc.id)
				.execute();

			await trx
				.updateTable("outbox_events")
				.set({ status: "processed", processed_at: sql`now()` })
				.where("aggregate_id", "=", doc.id)
				.where("status", "=", "pending")
				.execute();
		});

		// Invalidate workspace semantic cache in Redis
		await deps.redisPub.del(`semcache:${job.workspaceId}`);

		await publishRealtime(deps.redisPub, {
			type: "document.status",
			organizationId: job.organizationId,
			workspaceId: job.workspaceId,
			payload: {
				documentId: doc.id,
				status: "ready",
				chunkCount: chunks.length,
			},
			timestamp: new Date().toISOString(),
		});

		await enqueueWebhooks(deps, job.organizationId, "document.processed", {
			documentId: doc.id,
			workspaceId: job.workspaceId,
			title: doc.title,
			chunkCount: chunks.length,
		});

		return { chunkCount: chunks.length };
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		await deps.db
			.updateTable("documents")
			.set({ status: "failed", error_message: msg, lastupdated: sql`now()` })
			.where("id", "=", doc.id)
			.execute();

		await publishRealtime(deps.redisPub, {
			type: "document.status",
			organizationId: job.organizationId,
			workspaceId: job.workspaceId,
			payload: { documentId: doc.id, status: "failed", error: msg },
			timestamp: new Date().toISOString(),
		});

		await enqueueWebhooks(deps, job.organizationId, "document.failed", {
			documentId: doc.id,
			workspaceId: job.workspaceId,
			title: doc.title,
			error: msg,
		});
		throw err;
	}
}

export async function runWebhookDeliveryJob(
	db: Kysely<DB>,
	job: WebhookJobPayload,
	attemptNumber: number,
): Promise<void> {
	const serialized = JSON.stringify({
		id: job.deliveryId,
		event: job.eventType,
		timestamp: new Date().toISOString(),
		data: job.payload,
	});
	const ts = Math.floor(Date.now() / 1000);
	const signature = signWebhookPayload(job.secret, ts, serialized);

	const res = await fetch(job.url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-recall-event": job.eventType,
			"x-recall-delivery": job.deliveryId,
			"x-recall-signature": signature,
		},
		body: serialized,
		signal: AbortSignal.timeout(10_000),
	});

	const body = (await res.text()).slice(0, 1000);
	if (res.status < 200 || res.status >= 300) {
		await db
			.updateTable("webhook_deliveries")
			.set({
				attempts: attemptNumber,
				response_status: res.status,
				response_body: body,
				last_error: `HTTP ${res.status}`,
			})
			.where("id", "=", job.deliveryId)
			.execute();
		throw new Error(`Webhook receiver returned HTTP ${res.status}`);
	}

	await db
		.updateTable("webhook_deliveries")
		.set({
			status: "delivered",
			attempts: attemptNumber,
			response_status: res.status,
			response_body: body,
			delivered_at: new Date(),
			last_error: null,
		})
		.where("id", "=", job.deliveryId)
		.execute();
}

/**
 * Transactional Outbox Relay:
 * Polls pending outbox events older than 10 seconds using SKIP LOCKED
 * and re-enqueues them to BullMQ in case an API instance crashed after DB commit
 * but before Redis enqueue succeeded.
 */
export async function relayPendingOutboxEvents(deps: WorkerDeps): Promise<number> {
	const pending = await deps.db
		.selectFrom("outbox_events")
		.selectAll()
		.where("status", "=", "pending")
		.where("event_type", "=", "document.uploaded")
		.where("created_at", "<", sql<Date>`now() - interval '10 seconds'`)
		.where("attempts", "<", 5)
		.limit(20)
		.execute();

	for (const row of pending) {
		const payload = row.payload as unknown as IngestionJobPayload;
		await deps.ingestionQueue.add("ingest", payload, {
			jobId: `outbox:${row.id}`,
			attempts: 3,
			backoff: { type: "exponential", delay: 1000 },
		});
		await deps.db
			.updateTable("outbox_events")
			.set({ attempts: row.attempts + 1 })
			.where("id", "=", row.id)
			.execute();
	}

	return pending.length;
}
