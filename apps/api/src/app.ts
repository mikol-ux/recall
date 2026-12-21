import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import websocket from "@fastify/websocket";
import { type AiServices, createAiServices } from "@recall/ai";
import type { DB } from "@recall/db";
import type { RateLimiter } from "@recall/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { type Kysely, sql } from "kysely";
import type { Config } from "./config.js";
import { registerErrorHandler } from "./error.js";
import { authRoutes } from "./routes/auth.js";
import { chatRoutes } from "./routes/chat.js";
import { documentRoutes } from "./routes/documents.js";
import { organizationRoutes } from "./routes/organizations.js";
import { realtimeRoutes } from "./routes/realtime.js";
import { webhookRoutes } from "./routes/webhooks.js";
import { workspaceRoutes } from "./routes/workspaces.js";
import type { AuthPrincipal } from "./services/auth.js";
import {
	type CacheService,
	createCacheAndLimiter,
	type SemanticCache,
} from "./services/cache.js";
import { JobDispatcher } from "./services/ingestion.js";
import { RealtimeBus } from "./services/realtime.js";
import { createStorageService, type StorageService } from "./services/storage.js";
import type { WebhookSender } from "./services/webhooks.js";
import {
	createMetrics,
	type MetricsBundle,
	registerObservability,
} from "./telemetry.js";

declare module "fastify" {
	interface FastifyInstance {
		config: Config;
		db: Kysely<DB>;
		dbRead: Kysely<DB>;
		ai: AiServices;
		cache: CacheService;
		semanticCache: SemanticCache;
		rateLimiter: RateLimiter;
		storage: StorageService;
		realtime: RealtimeBus;
		jobs: JobDispatcher;
		metrics: MetricsBundle;
	}
	interface FastifyRequest {
		principal?: AuthPrincipal;
	}
}

export interface AppOptions {
	db: Kysely<DB>;
	dbRead?: Kysely<DB>;
	config?: Partial<Config>;
	logLevel?: string;
	webhookSender?: WebhookSender;
	localStorageDir?: string;
	collectDefaultMetrics?: boolean;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
	const config: Config = {
		NODE_ENV: options.config?.NODE_ENV ?? "test",
		PORT: options.config?.PORT ?? 3000,
		LOG_LEVEL:
			(options.logLevel as Config["LOG_LEVEL"]) ??
			options.config?.LOG_LEVEL ??
			"info",
		INSTANCE_ID: options.config?.INSTANCE_ID ?? "api-1",
		TRUST_PROXY: options.config?.TRUST_PROXY ?? true,
		CORS_ORIGINS: options.config?.CORS_ORIGINS,
		DATABASE_URL:
			options.config?.DATABASE_URL ??
			"postgres://recall:recall@localhost:5432/recall",
		DATABASE_REPLICA_URL: options.config?.DATABASE_REPLICA_URL,
		REDIS_URL: options.config?.REDIS_URL,
		JWT_SECRET:
			options.config?.JWT_SECRET ??
			"recall-dev-jwt-secret-change-in-production",
		JWT_ACCESS_TTL_SECONDS: options.config?.JWT_ACCESS_TTL_SECONDS ?? 900,
		JWT_REFRESH_TTL_DAYS: options.config?.JWT_REFRESH_TTL_DAYS ?? 14,
		S3_ENDPOINT: options.config?.S3_ENDPOINT,
		S3_BUCKET: options.config?.S3_BUCKET ?? "recall-documents",
		S3_REGION: options.config?.S3_REGION ?? "us-east-1",
		S3_ACCESS_KEY: options.config?.S3_ACCESS_KEY,
		S3_SECRET_KEY: options.config?.S3_SECRET_KEY,
		OPENAI_API_KEY: options.config?.OPENAI_API_KEY,
		OPENAI_CHAT_MODEL: options.config?.OPENAI_CHAT_MODEL ?? "gpt-4o-mini",
		OPENAI_EMBED_MODEL:
			options.config?.OPENAI_EMBED_MODEL ?? "text-embedding-3-small",
		OLLAMA_URL: options.config?.OLLAMA_URL,
		OLLAMA_CHAT_MODEL: options.config?.OLLAMA_CHAT_MODEL ?? "llama3.2",
		OLLAMA_EMBED_MODEL:
			options.config?.OLLAMA_EMBED_MODEL ?? "nomic-embed-text",
		RATE_LIMIT_CAPACITY: options.config?.RATE_LIMIT_CAPACITY ?? 60,
		RATE_LIMIT_REFILL_PER_SEC: options.config?.RATE_LIMIT_REFILL_PER_SEC ?? 2,
		PUBLIC_BASE_URL:
			options.config?.PUBLIC_BASE_URL ?? "http://localhost:3000",
	};

	const app = Fastify({
		logger: { level: config.LOG_LEVEL },
		trustProxy: config.TRUST_PROXY,
		genReqId: () => crypto.randomUUID(),
	});

	// Allow plain-text / binary upload bodies for local presigned upload endpoint
	app.addContentTypeParser(
		["text/plain", "text/markdown", "application/octet-stream"],
		{ parseAs: "string" },
		(_req, body, done) => done(null, body),
	);

	const ai = createAiServices({
		openaiApiKey: config.OPENAI_API_KEY,
		openaiChatModel: config.OPENAI_CHAT_MODEL,
		openaiEmbedModel: config.OPENAI_EMBED_MODEL,
		ollamaUrl: config.OLLAMA_URL,
		ollamaChatModel: config.OLLAMA_CHAT_MODEL,
		ollamaEmbedModel: config.OLLAMA_EMBED_MODEL,
	});

	const { cache, rateLimiter, semanticCache } = createCacheAndLimiter(
		config.REDIS_URL,
	);
	const storage = createStorageService({
		s3Endpoint: config.S3_ENDPOINT,
		s3Bucket: config.S3_BUCKET,
		s3Region: config.S3_REGION,
		s3AccessKey: config.S3_ACCESS_KEY,
		s3SecretKey: config.S3_SECRET_KEY,
		publicBaseUrl: config.PUBLIC_BASE_URL,
		localRootDir: options.localStorageDir,
	});
	const realtime = new RealtimeBus(config.REDIS_URL);
	const metrics = createMetrics(options.collectDefaultMetrics ?? false);
	const jobs = new JobDispatcher(
		{
			db: options.db,
			ai,
			storage,
			realtime,
			semanticCache,
			metrics,
			webhookSender: options.webhookSender,
		},
		config.REDIS_URL,
	);

	app.decorate("config", config);
	app.decorate("db", options.db);
	app.decorate("dbRead", options.dbRead ?? options.db);
	app.decorate("ai", ai);
	app.decorate("cache", cache);
	app.decorate("semanticCache", semanticCache);
	app.decorate("rateLimiter", rateLimiter);
	app.decorate("storage", storage);
	app.decorate("realtime", realtime);
	app.decorate("jobs", jobs);
	app.decorate("metrics", metrics);

	await app.register(helmet, {
		// Allow Swagger UI assets on /docs while enforcing standard security headers
		contentSecurityPolicy: false,
	});

	const allowedOrigins = config.CORS_ORIGINS
		? config.CORS_ORIGINS.split(",")
				.map((o) => o.trim())
				.filter(Boolean)
		: null;

	await app.register(cors, {
		origin: allowedOrigins ?? config.NODE_ENV !== "production",
		credentials: true,
		exposedHeaders: [
			"x-request-id",
			"x-trace-id",
			"x-ratelimit-limit",
			"x-ratelimit-remaining",
			"retry-after",
		],
	});

	await app.register(swagger, {
		openapi: {
			info: {
				title: "Recall API",
				description:
					"Multi-tenant AI knowledge platform with hybrid RAG, streaming SSE chat, real-time WebSockets, rate limiting, and signed webhooks.",
				version: "1.0.0",
			},
			components: {
				securitySchemes: {
					bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
					apiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
				},
			},
		},
	});

	await app.register(swaggerUi, {
		routePrefix: "/docs",
		uiConfig: { docExpansion: "list", deepLinking: true },
	});

	await app.register(websocket);

	registerErrorHandler(app);
	registerObservability(app, metrics, config.INSTANCE_ID);

	app.get(
		"/health",
		{
			schema: {
				tags: ["Health"],
				summary: "Liveness probe",
			},
		},
		async () => {
			await sql`select 1`.execute(options.db);
			return { status: "ok", instance: config.INSTANCE_ID };
		},
	);

	app.get(
		"/ready",
		{
			schema: {
				tags: ["Health"],
				summary: "Readiness probe verifying Postgres and dependencies",
			},
		},
		async (_req, rep) => {
			try {
				await sql`select 1`.execute(options.db);
				return {
					status: "ready",
					instance: config.INSTANCE_ID,
					llmCircuit: ai.llm.circuitState,
				};
			} catch {
				return rep.status(503).send({ status: "unavailable" });
			}
		},
	);

	await app.register(authRoutes);
	await app.register(organizationRoutes);
	await app.register(workspaceRoutes);
	await app.register(documentRoutes);
	await app.register(chatRoutes);
	await app.register(webhookRoutes);
	await app.register(realtimeRoutes);

	app.addHook("onClose", async () => {
		await jobs.close();
		await realtime.close();
		await cache.close();
	});

	return app;
}
