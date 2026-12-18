import { createDbCluster } from "@recall/db";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { loadEnvForApi } from "./env.js";

loadEnvForApi();
const config = loadConfig();
const cluster = createDbCluster(
	config.DATABASE_URL,
	config.DATABASE_REPLICA_URL,
);
const app = await buildApp({
	db: cluster.primary,
	dbRead: cluster.replica,
	config,
	logLevel: config.LOG_LEVEL,
	collectDefaultMetrics: true,
});

let shuttingDown = false;
async function shutdown(signal: string) {
	if (shuttingDown) return;
	shuttingDown = true;
	app.log.info({ signal }, "Shutting down gracefully...");
	const forceExit = setTimeout(() => process.exit(1), 10_000).unref();
	await app.close();
	await cluster.destroy();
	clearTimeout(forceExit);
	process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ port: config.PORT, host: "0.0.0.0" });
app.log.info(
	`Recall API (${config.INSTANCE_ID}) listening on http://localhost:${config.PORT} — OpenAPI docs at /docs`,
);
