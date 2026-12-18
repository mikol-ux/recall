import { z } from "zod";

const ConfigSchema = z.object({
	NODE_ENV: z
		.enum(["development", "test", "production"])
		.default("development"),
	PORT: z.coerce.number().int().positive().default(3000),
	LOG_LEVEL: z
		.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
		.default("info"),
	INSTANCE_ID: z.string().default("api-1"),
	DATABASE_URL: z.string().url(),
	DATABASE_REPLICA_URL: z.string().url().optional(),
	REDIS_URL: z.string().url().optional(),
	JWT_SECRET: z
		.string()
		.min(16)
		.default("recall-dev-jwt-secret-change-in-production"),
	JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
	JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(14),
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
	RATE_LIMIT_CAPACITY: z.coerce.number().int().positive().default(60),
	RATE_LIMIT_REFILL_PER_SEC: z.coerce.number().positive().default(2),
	PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
	const cleaned = Object.fromEntries(
		Object.entries(env).map(([k, v]) => [k, v === "" ? undefined : v]),
	);
	const parsed = ConfigSchema.safeParse(cleaned);
	if (!parsed.success) {
		console.error(
			"Invalid configuration:",
			parsed.error.flatten().fieldErrors,
		);
		process.exit(1);
	}
	return parsed.data;
}
