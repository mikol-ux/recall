import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "./helpers.js";

describe("health, observability, and OpenAPI docs", () => {
	let t: Awaited<ReturnType<typeof createTestApp>>;

	beforeAll(async () => {
		t = await createTestApp();
	});

	afterAll(async () => {
		await t.close();
	});

	it("returns healthy and ready with request correlation and Helmet security headers", async () => {
		const health = await t.app.inject({ method: "GET", url: "/health" });
		expect(health.statusCode).toBe(200);
		expect(health.json().status).toBe("ok");
		expect(health.headers["x-request-id"]).toBeTruthy();
		expect(health.headers["x-trace-id"]).toBeTruthy();
		expect(health.headers["x-content-type-options"]).toBe("nosniff");

		const ready = await t.app.inject({ method: "GET", url: "/ready" });
		expect(ready.statusCode).toBe(200);
		expect(ready.json().status).toBe("ready");
	});

	it("exposes Prometheus metrics and OpenAPI specification", async () => {
		const metrics = await t.app.inject({ method: "GET", url: "/metrics" });
		expect(metrics.statusCode).toBe(200);
		expect(metrics.body).toContain("recall_http_requests_total");

		const spec = await t.app.inject({ method: "GET", url: "/docs/json" });
		expect(spec.statusCode).toBe(200);
		expect(spec.json().info.title).toBe("Recall API");
	});
});
