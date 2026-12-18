import type { DB } from "@recall/db";
import {
	retryWithBackoff,
	signWebhookPayload,
	type WebhookEventType,
	type WebhookJobPayload,
} from "@recall/shared";
import type { Queue } from "bullmq";
import type { Kysely } from "kysely";

export type WebhookSender = (
	url: string,
	headers: Record<string, string>,
	body: string,
) => Promise<{ status: number; body: string }>;

const defaultWebhookSender: WebhookSender = async (url, headers, body) => {
	const res = await fetch(url, {
		method: "POST",
		headers,
		body,
		signal: AbortSignal.timeout(10_000),
	});
	const text = (await res.text()).slice(0, 1000);
	return { status: res.status, body: text };
};

export async function deliverWebhookJob(
	db: Kysely<DB>,
	job: WebhookJobPayload,
	sender: WebhookSender = defaultWebhookSender,
	maxAttempts = 3,
): Promise<void> {
	const serialized = JSON.stringify({
		id: job.deliveryId,
		event: job.eventType,
		timestamp: new Date().toISOString(),
		data: job.payload,
	});

	let attempts = 0;
	let lastStatus: number | null = null;
	let lastBody: string | null = null;

	try {
		await retryWithBackoff(
			async (attempt) => {
				attempts = attempt;
				const ts = Math.floor(Date.now() / 1000);
				const signature = signWebhookPayload(job.secret, ts, serialized);
				const res = await sender(
					job.url,
					{
						"content-type": "application/json",
						"x-recall-event": job.eventType,
						"x-recall-delivery": job.deliveryId,
						"x-recall-signature": signature,
					},
					serialized,
				);
				lastStatus = res.status;
				lastBody = res.body;
				if (res.status < 200 || res.status >= 300) {
					throw new Error(`Receiver returned HTTP ${res.status}`);
				}
			},
			{ maxAttempts, baseDelayMs: 50, maxDelayMs: 500 },
		);

		await db
			.updateTable("webhook_deliveries")
			.set({
				status: "delivered",
				attempts,
				response_status: lastStatus,
				response_body: lastBody,
				delivered_at: new Date(),
				last_error: null,
			})
			.where("id", "=", job.deliveryId)
			.execute();
	} catch (err) {
		await db
			.updateTable("webhook_deliveries")
			.set({
				status: "failed",
				attempts,
				response_status: lastStatus,
				response_body: lastBody,
				last_error: err instanceof Error ? err.message : String(err),
			})
			.where("id", "=", job.deliveryId)
			.execute();
	}
}

export async function enqueueOrgWebhooks(
	db: Kysely<DB>,
	organizationId: string,
	eventType: WebhookEventType,
	payload: Record<string, unknown>,
	opts: {
		webhookQueue?: Queue<WebhookJobPayload>;
		sender?: WebhookSender;
		trackPromise?: (p: Promise<void>) => void;
	} = {},
): Promise<number> {
	const hooks = await db
		.selectFrom("webhooks")
		.selectAll()
		.where("organization_id", "=", organizationId)
		.where("active", "=", true)
		.execute();

	const matching = hooks.filter((h) => h.events.includes(eventType));
	if (matching.length === 0) return 0;

	for (const hook of matching) {
		const delivery = await db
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

		const job: WebhookJobPayload = {
			deliveryId: delivery.id,
			webhookId: hook.id,
			url: hook.url,
			secret: hook.secret,
			eventType,
			payload,
		};

		if (opts.webhookQueue) {
			await opts.webhookQueue.add(eventType, job, {
				jobId: delivery.id,
				attempts: 5,
				backoff: { type: "exponential", delay: 1000 },
			});
		} else {
			const p = deliverWebhookJob(db, job, opts.sender);
			opts.trackPromise?.(p);
		}
	}

	return matching.length;
}
