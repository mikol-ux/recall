import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

const WorkerConfigSchema = z.object({
	DATABASE_URL: z.string().url(),
	REDIS_URL: z.string().url().default("redis://localhost:6379"),
	S3_ENDPOINT: z.string().url().optional(),
	S3_BUCKET: z.string().default("recall-documents"),
	S3_REGION: z.string().default("us-east-1"),
	S3_ACCESS_KEY: z.string().optional(),
	S3_SECRET_KEY: z.string().optional(),
	OPENAI_API_KEY: z.string().optional(),
	OPENAI_CHAT_MODEL: z.string().default("gpt-4o-mini"),
	OPENAI_EMBED_MODEL: z.string().default("text-embedding-3-small"),
	OLLAMA_URL: z.string().url().optional(),
	OLLAMA_CHAT_MODEL: z.string().default("llama3.2"),
	OLLAMA_EMBED_MODEL: z.string().default("nomic-embed-text"),
	WORKER_CONCURRENCY: z.coerce.number().int().positive().default(5),
	OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(5_000),
	WORKER_METRICS_PORT: z.coerce.number().int().positive().default(9100),
});

export type WorkerConfig = z.infer<typeof WorkerConfigSchema>;

export function loadWorkerConfig(): WorkerConfig {
	const cleaned = Object.fromEntries(
		Object.entries(process.env).map(([k, v]) => [k, v === "" ? undefined : v]),
	);
	const parsed = WorkerConfigSchema.safeParse(cleaned);
	if (!parsed.success) {
		console.error(
			"Invalid worker configuration:",
			parsed.error.flatten().fieldErrors,
		);
		process.exit(1);
	}
	return parsed.data;
}
