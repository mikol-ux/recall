import { type AiServices, chunkText } from "@recall/ai";
import type { DB } from "@recall/db";
import {
	type IngestionJobPayload,
	QUEUE_NAMES,
	type WebhookJobPayload,
} from "@recall/shared";
import { Queue } from "bullmq";
import { type Kysely, sql } from "kysely";
import type { MetricsBundle } from "../telemetry.js";
import type { SemanticCache } from "./cache.js";
import type { RealtimeBus } from "./realtime.js";
import type { StorageService } from "./storage.js";
import { enqueueOrgWebhooks, type WebhookSender } from "./webhooks.js";

export interface IngestionDeps {
	db: Kysely<DB>;
	ai: AiServices;
	storage: StorageService;
	realtime: RealtimeBus;
	semanticCache: SemanticCache;
	metrics: MetricsBundle;
	webhookQueue?: Queue<WebhookJobPayload>;
	webhookSender?: WebhookSender;
	trackPromise?: (p: Promise<void>) => void;
}

/**
 * Idempotent ingestion pipeline:
 *   extract text -> chunk -> embed -> transactional chunk replacement ->
 *   mark document ready -> invalidate semantic cache -> publish realtime event ->
 *   trigger webhooks.
 *
 * Safe to retry after a mid-job worker crash: old chunks are atomically replaced
 * inside a single Postgres transaction, never leaving partial or duplicate chunks.
 */
export async function processDocumentIngestion(
	deps: IngestionDeps,
	job: IngestionJobPayload,
): Promise<{ chunkCount: number }> {
	const { db, ai, storage, realtime, semanticCache, metrics } = deps;

	const doc = await db
		.selectFrom("documents")
		.selectAll()
		.where("id", "=", job.documentId)
		.executeTakeFirst();

	if (!doc) {
		return { chunkCount: 0 };
	}

	await db
		.updateTable("documents")
		.set({ status: "processing", error_message: null, lastupdated: sql`now()` })
		.where("id", "=", doc.id)
		.execute();

	await realtime.publish({
		type: "document.status",
		organizationId: job.organizationId,
		workspaceId: job.workspaceId,
		payload: { documentId: doc.id, status: "processing" },
		timestamp: new Date().toISOString(),
	});

	try {
		let text = doc.content;
		if ((!text || text.trim().length === 0) && doc.storage_key) {
			text = await storage.getObjectText(doc.storage_key);
		}

		const chunks = chunkText(text);
		const embeddings =
			chunks.length > 0
				? await ai.embeddings.embed(chunks.map((c) => c.content))
				: [];

		await db.transaction().execute(async (trx) => {
			// Replace chunks atomically so retries never create duplicates or gaps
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

		await semanticCache.invalidateWorkspace(job.workspaceId);
		metrics.ingestionJobsTotal.inc({ status: "ready" });

		await realtime.publish({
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

		await enqueueOrgWebhooks(
			db,
			job.organizationId,
			"document.processed",
			{
				documentId: doc.id,
				workspaceId: job.workspaceId,
				title: doc.title,
				chunkCount: chunks.length,
			},
			{
				webhookQueue: deps.webhookQueue,
				sender: deps.webhookSender,
				trackPromise: deps.trackPromise,
			},
		);

		return { chunkCount: chunks.length };
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		await db
			.updateTable("documents")
			.set({ status: "failed", error_message: msg, lastupdated: sql`now()` })
			.where("id", "=", doc.id)
			.execute();

		metrics.ingestionJobsTotal.inc({ status: "failed" });

		await realtime.publish({
			type: "document.status",
			organizationId: job.organizationId,
			workspaceId: job.workspaceId,
			payload: { documentId: doc.id, status: "failed", error: msg },
			timestamp: new Date().toISOString(),
		});

		await enqueueOrgWebhooks(
			db,
			job.organizationId,
			"document.failed",
			{
				documentId: doc.id,
				workspaceId: job.workspaceId,
				title: doc.title,
				error: msg,
			},
			{
				webhookQueue: deps.webhookQueue,
				sender: deps.webhookSender,
				trackPromise: deps.trackPromise,
			},
		);

		throw err;
	}
}

export class JobDispatcher {
	private readonly ingestionQueue?: Queue<IngestionJobPayload>;
	private readonly webhookQueue?: Queue<WebhookJobPayload>;
	private readonly pendingLocal = new Set<Promise<unknown>>();

	constructor(
		private readonly deps: Omit<
			IngestionDeps,
			"webhookQueue" | "trackPromise"
		>,
		redisUrl?: string,
	) {
		if (redisUrl) {
			const parsed = new URL(redisUrl);
			const connection = {
				host: parsed.hostname,
				port: Number(parsed.port || 6379),
				...(parsed.password ? { password: parsed.password } : {}),
			};
			this.ingestionQueue = new Queue<IngestionJobPayload>(
				QUEUE_NAMES.INGESTION,
				{ connection },
			);
			this.webhookQueue = new Queue<WebhookJobPayload>(QUEUE_NAMES.WEBHOOKS, {
				connection,
			});
		}
	}

	private track(p: Promise<unknown>) {
		this.pendingLocal.add(p);
		void p.finally(() => this.pendingLocal.delete(p));
	}

	async enqueueIngestion(job: IngestionJobPayload): Promise<void> {
		if (this.ingestionQueue) {
			await this.ingestionQueue.add("ingest", job, {
				jobId: `${job.documentId}:${job.attemptId ?? Date.now()}`,
				attempts: 3,
				backoff: { type: "exponential", delay: 1000 },
				removeOnComplete: 500,
				removeOnFail: 1000,
			});
			return;
		}

		// Standalone / test mode: process asynchronously in-process
		const task = processDocumentIngestion(
			{
				...this.deps,
				webhookQueue: this.webhookQueue,
				trackPromise: (p) => this.track(p),
			},
			job,
		).catch(() => {
			// Status already persisted as 'failed'
		});
		this.track(task);
	}

	/** Waits for all in-process background jobs (ingestion + webhooks) to finish. */
	async drain(): Promise<void> {
		while (this.pendingLocal.size > 0) {
			await Promise.allSettled([...this.pendingLocal]);
		}
	}

	async close(): Promise<void> {
		await this.drain();
		if (this.ingestionQueue) await this.ingestionQueue.close();
		if (this.webhookQueue) await this.webhookQueue.close();
	}
}
