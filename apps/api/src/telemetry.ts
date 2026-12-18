import type { FastifyInstance } from "fastify";
import {
	Counter,
	collectDefaultMetrics,
	Gauge,
	Histogram,
	Registry,
} from "prom-client";

export interface MetricsBundle {
	registry: Registry;
	httpRequestsTotal: Counter;
	httpRequestDuration: Histogram;
	cacheHitsTotal: Counter;
	cacheMissesTotal: Counter;
	rateLimitRejectedTotal: Counter;
	llmTokensTotal: Counter;
	llmCostUsdTotal: Counter;
	ingestionJobsTotal: Counter;
	activeWsConnections: Gauge;
}

export function createMetrics(collectNodeDefaults = false): MetricsBundle {
	const registry = new Registry();
	if (collectNodeDefaults) {
		collectDefaultMetrics({ register: registry });
	}

	const httpRequestsTotal = new Counter({
		name: "recall_http_requests_total",
		help: "Total HTTP requests processed",
		labelNames: ["method", "route", "status_code"] as const,
		registers: [registry],
	});

	const httpRequestDuration = new Histogram({
		name: "recall_http_request_duration_seconds",
		help: "HTTP request latency in seconds",
		labelNames: ["method", "route", "status_code"] as const,
		buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
		registers: [registry],
	});

	const cacheHitsTotal = new Counter({
		name: "recall_cache_hits_total",
		help: "Cache hits by namespace",
		labelNames: ["namespace"] as const,
		registers: [registry],
	});

	const cacheMissesTotal = new Counter({
		name: "recall_cache_misses_total",
		help: "Cache misses by namespace",
		labelNames: ["namespace"] as const,
		registers: [registry],
	});

	const rateLimitRejectedTotal = new Counter({
		name: "recall_rate_limit_rejected_total",
		help: "Requests rejected by token-bucket rate limiter",
		labelNames: ["scope"] as const,
		registers: [registry],
	});

	const llmTokensTotal = new Counter({
		name: "recall_llm_tokens_total",
		help: "LLM tokens consumed per tenant and direction",
		labelNames: ["organization_id", "model", "direction"] as const,
		registers: [registry],
	});

	const llmCostUsdTotal = new Counter({
		name: "recall_llm_cost_usd_total",
		help: "Estimated LLM cost in USD per tenant",
		labelNames: ["organization_id", "model"] as const,
		registers: [registry],
	});

	const ingestionJobsTotal = new Counter({
		name: "recall_ingestion_jobs_total",
		help: "Document ingestion jobs completed by status",
		labelNames: ["status"] as const,
		registers: [registry],
	});

	const activeWsConnections = new Gauge({
		name: "recall_active_ws_connections",
		help: "Active WebSocket connections on this API instance",
		registers: [registry],
	});

	return {
		registry,
		httpRequestsTotal,
		httpRequestDuration,
		cacheHitsTotal,
		cacheMissesTotal,
		rateLimitRejectedTotal,
		llmTokensTotal,
		llmCostUsdTotal,
		ingestionJobsTotal,
		activeWsConnections,
	};
}

export function registerObservability(
	app: FastifyInstance,
	metrics: MetricsBundle,
	instanceId: string,
) {
	app.addHook("onRequest", async (req, rep) => {
		const traceId =
			(req.headers["x-trace-id"] as string | undefined) ??
			crypto.randomUUID().replace(/-/g, "");
		(req as { startTimeNs?: bigint; traceId?: string }).startTimeNs =
			process.hrtime.bigint();
		(req as { traceId?: string }).traceId = traceId;

		rep.header("x-request-id", req.id);
		rep.header("x-trace-id", traceId);
		rep.header("x-instance-id", instanceId);
	});

	app.addHook("onResponse", async (req, rep) => {
		const start = (req as { startTimeNs?: bigint }).startTimeNs;
		const route = req.routeOptions?.url ?? req.url;
		const labels = {
			method: req.method,
			route,
			status_code: String(rep.statusCode),
		};
		metrics.httpRequestsTotal.inc(labels);
		if (start !== undefined) {
			const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
			metrics.httpRequestDuration.observe(labels, durationSec);
		}
	});

	app.get(
		"/metrics",
		{
			schema: {
				tags: ["Observability"],
				summary: "Prometheus metrics scrape endpoint",
			},
		},
		async (_req, rep) => {
			rep.header("content-type", metrics.registry.contentType);
			return metrics.registry.metrics();
		},
	);
}
