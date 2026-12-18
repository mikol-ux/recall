import { createServer } from "node:http";
import { S3Client } from "@aws-sdk/client-s3";
import { createAiServices } from "@recall/ai";
import { createDb } from "@recall/db";
import {
	type IngestionJobPayload,
	QUEUE_NAMES,
	type WebhookJobPayload,
} from "@recall/shared";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { Counter, collectDefaultMetrics, Registry } from "prom-client";
import { loadWorkerConfig } from "./config.js";
import {
	relayPendingOutboxEvents,
	runIngestionJob,
	runWebhookDeliveryJob,
} from "./processors.js";

const config = loadWorkerConfig();
const db = createDb(config.DATABASE_URL, 10);
const ai = createAiServices({
	openaiApiKey: config.OPENAI_API_KEY,
	openaiChatModel: config.OPENAI_CHAT_MODEL,
	openaiEmbedModel: config.OPENAI_EMBED_MODEL,
	ollamaUrl: config.OLLAMA_URL,
	ollamaChatModel: config.OLLAMA_CHAT_MODEL,
	ollamaEmbedModel: config.OLLAMA_EMBED_MODEL,
});

const parsedRedis = new URL(config.REDIS_URL);
const bullConnection = {
	host: parsedRedis.hostname,
	port: Number(parsedRedis.port || 6379),
	...(parsedRedis.password ? { password: parsedRedis.password } : {}),
};

const redisPub = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 3 });
const ingestionQueue = new Queue<IngestionJobPayload>(QUEUE_NAMES.INGESTION, {
	connection: bullConnection,
});
const webhookQueue = new Queue<WebhookJobPayload>(QUEUE_NAMES.WEBHOOKS, {
	connection: bullConnection,
});

const s3 =
	config.S3_ENDPOINT && config.S3_ACCESS_KEY && config.S3_SECRET_KEY
		? {
				bucket: config.S3_BUCKET,
				client: new S3Client({
					endpoint: config.S3_ENDPOINT,
					region: config.S3_REGION,
					forcePathStyle: true,
					credentials: {
						accessKeyId: config.S3_ACCESS_KEY,
						secretAccessKey: config.S3_SECRET_KEY,
					},
				}),
			}
		: undefined;

const registry = new Registry();
collectDefaultMetrics({ register: registry });
const jobsProcessed = new Counter({
	name: "recall_worker_jobs_total",
	help: "Background worker jobs processed",
	labelNames: ["queue", "status"] as const,
	registers: [registry],
});

const deps = { db, ai, redisPub, webhookQueue, ingestionQueue, s3 };

const ingestionWorker = new Worker<IngestionJobPayload>(
	QUEUE_NAMES.INGESTION,
	async (job) => {
		try {
			const res = await runIngestionJob(deps, job.data);
			jobsProcessed.inc({ queue: QUEUE_NAMES.INGESTION, status: "completed" });
			return res;
		} catch (err) {
			jobsProcessed.inc({ queue: QUEUE_NAMES.INGESTION, status: "failed" });
			throw err;
		}
	},
	{ connection: bullConnection, concurrency: config.WORKER_CONCURRENCY },
);

const webhookWorker = new Worker<WebhookJobPayload>(
	QUEUE_NAMES.WEBHOOKS,
	async (job) => {
		try {
			await runWebhookDeliveryJob(db, job.data, job.attemptsMade + 1);
			jobsProcessed.inc({ queue: QUEUE_NAMES.WEBHOOKS, status: "completed" });
		} catch (err) {
			jobsProcessed.inc({ queue: QUEUE_NAMES.WEBHOOKS, status: "failed" });
			if (job.attemptsMade + 1 >= (job.opts.attempts ?? 5)) {
				await db
					.updateTable("webhook_deliveries")
					.set({ status: "failed" })
					.where("id", "=", job.data.deliveryId)
					.execute();
			}
			throw err;
		}
	},
	{ connection: bullConnection, concurrency: config.WORKER_CONCURRENCY },
);

const outboxTimer = setInterval(() => {
	void relayPendingOutboxEvents(deps).catch((err) => {
		console.error("Outbox relay error:", err);
	});
}, config.OUTBOX_POLL_INTERVAL_MS);

// Expose /health and /metrics for Prometheus scraping
const metricsServer = createServer(async (req, res) => {
	if (req.url === "/health") {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ status: "ok" }));
		return;
	}
	if (req.url === "/metrics") {
		res.writeHead(200, { "content-type": registry.contentType });
		res.end(await registry.metrics());
		return;
	}
	res.writeHead(404).end();
});
metricsServer.listen(config.WORKER_METRICS_PORT, "0.0.0.0", () => {
	console.log(
		`Recall Worker running (concurrency=${config.WORKER_CONCURRENCY}) — metrics on :${config.WORKER_METRICS_PORT}/metrics`,
	);
});

let shuttingDown = false;
async function shutdown(signal: string) {
	if (shuttingDown) return;
	shuttingDown = true;
	console.log(`Worker shutting down (${signal})...`);
	clearInterval(outboxTimer);
	metricsServer.close();
	await Promise.allSettled([
		ingestionWorker.close(),
		webhookWorker.close(),
		ingestionQueue.close(),
		webhookQueue.close(),
		redisPub.quit(),
		db.destroy(),
	]);
	process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
