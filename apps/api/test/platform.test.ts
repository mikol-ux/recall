import { verifyWebhookSignature } from "@recall/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createTestApp } from "./helpers.js";

interface CapturedWebhook {
	url: string;
	headers: Record<string, string>;
	body: string;
}

describe("Recall platform end-to-end", () => {
	const deliveredWebhooks: CapturedWebhook[] = [];
	let t: Awaited<ReturnType<typeof createTestApp>>;

	beforeAll(async () => {
		t = await createTestApp({
			webhookSender: async (url, headers, body) => {
				deliveredWebhooks.push({ url, headers, body });
				return { status: 200, body: "received" };
			},
		});
	});

	beforeEach(async () => {
		deliveredWebhooks.length = 0;
		await t.reset();
	});

	afterAll(async () => {
		await t.close();
	});

	async function signupTenant(
		email: string,
		orgName: string,
		orgSlug: string,
	) {
		const res = await t.app.inject({
			method: "POST",
			url: "/api/v1/auth/signup",
			payload: {
				email,
				name: orgName,
				password: "Password123!",
				organizationName: orgName,
				organizationSlug: orgSlug,
			},
		});
		expect(res.statusCode).toBe(201);
		return res.json() as {
			accessToken: string;
			refreshToken: string;
			user: { id: string; email: string };
			organization: { id: string; slug: string };
		};
	}

	it("handles signup, login, refresh-token rotation, reuse detection, and API keys", async () => {
		const a = await signupTenant("alice@acme.dev", "Acme", "acme");

		// Duplicate org slug -> 409
		const dup = await t.app.inject({
			method: "POST",
			url: "/api/v1/organizations",
			headers: { authorization: `Bearer ${a.accessToken}` },
			payload: { name: "Acme 2", slug: "acme" },
		});
		expect(dup.statusCode).toBe(409);

		// Refresh token rotation
		const r1 = await t.app.inject({
			method: "POST",
			url: "/api/v1/auth/refresh",
			payload: { refreshToken: a.refreshToken },
		});
		expect(r1.statusCode).toBe(200);
		const rotated = r1.json() as { accessToken: string; refreshToken: string };

		// Replaying old refresh token revokes the entire family!
		const replay = await t.app.inject({
			method: "POST",
			url: "/api/v1/auth/refresh",
			payload: { refreshToken: a.refreshToken },
		});
		expect(replay.statusCode).toBe(401);

		const afterRevoke = await t.app.inject({
			method: "POST",
			url: "/api/v1/auth/refresh",
			payload: { refreshToken: rotated.refreshToken },
		});
		expect(afterRevoke.statusCode).toBe(401);

		// Scoped API key creation & auth
		const keyRes = await t.app.inject({
			method: "POST",
			url: `/api/v1/organizations/${a.organization.id}/api-keys`,
			headers: { authorization: `Bearer ${a.accessToken}` },
			payload: { name: "CI Bot", role: "admin" },
		});
		expect(keyRes.statusCode).toBe(201);
		const apiKey = keyRes.json().apiKey as string;
		const keyId = keyRes.json().id as string;

		const meWithKey = await t.app.inject({
			method: "GET",
			url: "/api/v1/auth/me",
			headers: { "x-api-key": apiKey },
		});
		expect(meWithKey.statusCode).toBe(200);
		expect(meWithKey.json().principal.kind).toBe("api_key");

		// Revoke API key -> rejected
		const rev = await t.app.inject({
			method: "DELETE",
			url: `/api/v1/organizations/${a.organization.id}/api-keys/${keyId}`,
			headers: { authorization: `Bearer ${a.accessToken}` },
		});
		expect(rev.statusCode).toBe(204);

		const rejected = await t.app.inject({
			method: "GET",
			url: "/api/v1/auth/me",
			headers: { "x-api-key": apiKey },
		});
		expect(rejected.statusCode).toBe(401);
	});

	it("strictly enforces multi-tenant isolation across organizations, workspaces, and documents", async () => {
		const tenantA = await signupTenant("a@alpha.io", "Alpha", "alpha");
		const tenantB = await signupTenant("b@beta.io", "Beta", "beta");

		const wsRes = await t.app.inject({
			method: "POST",
			url: `/api/v1/organizations/${tenantA.organization.id}/workspaces`,
			headers: { authorization: `Bearer ${tenantA.accessToken}` },
			payload: { name: "Secret Roadmap" },
		});
		const wsId = wsRes.json().id as string;

		const docRes = await t.app.inject({
			method: "POST",
			url: `/api/v1/workspaces/${wsId}/documents`,
			headers: { authorization: `Bearer ${tenantA.accessToken}` },
			payload: { title: "Q4 Strategy", content: "Confidential launch details." },
		});
		const docId = docRes.json().id as string;
		await t.app.jobs.drain();

		// Tenant B must receive 403 everywhere on Tenant A's resources
		const orgRead = await t.app.inject({
			method: "GET",
			url: `/api/v1/organizations/${tenantA.organization.id}`,
			headers: { authorization: `Bearer ${tenantB.accessToken}` },
		});
		expect(orgRead.statusCode).toBe(403);

		const wsRead = await t.app.inject({
			method: "GET",
			url: `/api/v1/workspaces/${wsId}/documents`,
			headers: { authorization: `Bearer ${tenantB.accessToken}` },
		});
		expect(wsRead.statusCode).toBe(403);

		const docRead = await t.app.inject({
			method: "GET",
			url: `/api/v1/documents/${docId}`,
			headers: { authorization: `Bearer ${tenantB.accessToken}` },
		});
		expect(docRead.statusCode).toBe(403);

		const chatAttempt = await t.app.inject({
			method: "POST",
			url: `/api/v1/workspaces/${wsId}/chat`,
			headers: { authorization: `Bearer ${tenantB.accessToken}` },
			payload: { question: "What is the secret?" },
		});
		expect(chatAttempt.statusCode).toBe(403);
	});

	it("paginates 25 documents with keyset cursors without duplicates or skips", async () => {
		const tenant = await signupTenant("p@page.io", "Pager", "pager");
		const wsId = (
			await t.app.inject({
				method: "POST",
				url: `/api/v1/organizations/${tenant.organization.id}/workspaces`,
				headers: { authorization: `Bearer ${tenant.accessToken}` },
				payload: { name: "Docs" },
			})
		).json().id as string;

		for (let i = 0; i < 25; i++) {
			await t.app.inject({
				method: "POST",
				url: `/api/v1/workspaces/${wsId}/documents`,
				headers: { authorization: `Bearer ${tenant.accessToken}` },
				payload: { title: `Doc ${i}`, content: "", autoIngest: false },
			});
		}

		const seen = new Set<string>();
		let cursor: string | null = null;
		let pages = 0;

		do {
			const url: string = `/api/v1/workspaces/${wsId}/documents?limit=10${cursor ? `&cursor=${cursor}` : ""}`;
			const res = await t.app.inject({
				method: "GET",
				url,
				headers: { authorization: `Bearer ${tenant.accessToken}` },
			});
			expect(res.statusCode).toBe(200);
			const body = res.json();
			for (const item of body.items) seen.add(item.id);
			cursor = body.nextCursor;
			pages++;
		} while (cursor);

		expect(pages).toBe(3);
		expect(seen.size).toBe(25);
	});

	it("runs presigned upload, idempotent ingestion, hybrid search, RAG SSE streaming, semantic cache, and signed webhooks", async () => {
		const tenant = await signupTenant("rag@recall.dev", "Recall Inc", "recall");
		const auth = { authorization: `Bearer ${tenant.accessToken}` };

		// Register signed webhook for document.processed
		const hookRes = await t.app.inject({
			method: "POST",
			url: `/api/v1/organizations/${tenant.organization.id}/webhooks`,
			headers: auth,
			payload: {
				url: "https://example.test/webhook",
				events: ["document.processed"],
			},
		});
		expect(hookRes.statusCode).toBe(201);
		const hook = hookRes.json() as { id: string; secret: string };

		const wsId = (
			await t.app.inject({
				method: "POST",
				url: `/api/v1/organizations/${tenant.organization.id}/workspaces`,
				headers: auth,
				payload: { name: "Architecture" },
			})
		).json().id as string;

		// 1. Presigned upload flow -> local upload -> ingest
		const upMeta = await t.app.inject({
			method: "POST",
			url: `/api/v1/workspaces/${wsId}/documents/upload-url`,
			headers: auth,
			payload: {
				title: "Caching Guide",
				fileName: "caching.md",
				mimeType: "text/markdown",
			},
		});
		expect(upMeta.statusCode).toBe(201);
		const { document: uploadedDoc, storageKey } = upMeta.json();

		const putRes = await t.app.inject({
			method: "PUT",
			url: `/api/v1/uploads?key=${encodeURIComponent(storageKey)}`,
			headers: { ...auth, "content-type": "text/markdown" },
			payload:
				"Recall uses a Redis Lua token-bucket script to enforce atomic rate limits across multiple Fastify instances. Cache-aside reduces p95 read latency below 20ms.",
		});
		expect(putRes.statusCode).toBe(200);

		const ingest1 = await t.app.inject({
			method: "POST",
			url: `/api/v1/documents/${uploadedDoc.id}/ingest`,
			headers: auth,
		});
		expect(ingest1.statusCode).toBe(202);
		await t.app.jobs.drain();

		// Idempotency check: ingesting the same document again must not duplicate chunks
		await t.app.inject({
			method: "POST",
			url: `/api/v1/documents/${uploadedDoc.id}/ingest`,
			headers: auth,
		});
		await t.app.jobs.drain();

		const chunksAfterRetry = await t.db
			.selectFrom("document_chunks")
			.select("id")
			.where("document_id", "=", uploadedDoc.id)
			.execute();
		expect(chunksAfterRetry.length).toBe(1);

		// Verify signed webhook delivery + audit log
		expect(deliveredWebhooks.length).toBeGreaterThanOrEqual(1);
		const lastHook = deliveredWebhooks.at(-1)!;
		expect(
			verifyWebhookSignature(
				hook.secret,
				lastHook.body,
				lastHook.headers["x-recall-signature"]!,
			),
		).toBe(true);

		const deliveries = await t.app.inject({
			method: "GET",
			url: `/api/v1/organizations/${tenant.organization.id}/webhooks/${hook.id}/deliveries`,
			headers: auth,
		});
		expect(deliveries.statusCode).toBe(200);
		expect(deliveries.json().items[0].status).toBe("delivered");

		// 2. Hybrid search
		const search = await t.app.inject({
			method: "GET",
			url: `/api/v1/workspaces/${wsId}/documents/search?q=Redis%20Lua%20rate%20limits`,
			headers: auth,
		});
		expect(search.statusCode).toBe(200);
		expect(search.json().results.length).toBeGreaterThan(0);
		expect(search.json().results[0].documentTitle).toBe("Caching Guide");

		// 3. RAG Chat (JSON) -> cited answer + usage recorded
		const chat1 = await t.app.inject({
			method: "POST",
			url: `/api/v1/workspaces/${wsId}/chat`,
			headers: auth,
			payload: { question: "How does Recall enforce rate limits?" },
		});
		expect(chat1.statusCode).toBe(200);
		expect(chat1.json().cached).toBe(false);
		expect(chat1.json().answer).toContain("Redis Lua");
		expect(chat1.json().citations.length).toBeGreaterThan(0);

		// 4. Repeat question -> hits semantic cache!
		const chat2 = await t.app.inject({
			method: "POST",
			url: `/api/v1/workspaces/${wsId}/chat`,
			headers: auth,
			payload: { question: "How does Recall enforce rate limits?" },
		});
		expect(chat2.statusCode).toBe(200);
		expect(chat2.json().cached).toBe(true);

		// 5. RAG Chat in SSE streaming mode
		const sse = await t.app.inject({
			method: "POST",
			url: `/api/v1/workspaces/${wsId}/chat`,
			headers: auth,
			payload: {
				question: "What does cache-aside reduce latency to?",
				stream: true,
			},
		});
		expect(sse.statusCode).toBe(200);
		expect(sse.headers["content-type"]).toContain("text/event-stream");
		expect(sse.body).toContain("event: meta");
		expect(sse.body).toContain("event: token");
		expect(sse.body).toContain("event: done");

		// 6. Usage analytics recorded
		const usage = await t.app.inject({
			method: "GET",
			url: `/api/v1/organizations/${tenant.organization.id}/usage`,
			headers: auth,
		});
		expect(usage.statusCode).toBe(200);
		expect(usage.json().last24Hours.requests).toBeGreaterThanOrEqual(1);
		expect(usage.json().last24Hours.tokens).toBeGreaterThan(0);
	});

	it("streams presence and live document status updates over WebSockets", async () => {
		const address = await t.app.listen({ port: 0, host: "127.0.0.1" });
		const wsBase = address.replace(/^http/, "ws");

		const tenant = await signupTenant("ws@recall.dev", "Realtime", "realtime");
		const auth = { authorization: `Bearer ${tenant.accessToken}` };
		const wsId = (
			await t.app.inject({
				method: "POST",
				url: `/api/v1/organizations/${tenant.organization.id}/workspaces`,
				headers: auth,
				payload: { name: "Live Room" },
			})
		).json().id as string;

		const received: Array<{ type: string; payload?: Record<string, unknown> }> =
			[];
		const client = new WebSocket(
			`${wsBase}/api/v1/workspaces/${wsId}/ws?token=${tenant.accessToken}`,
		);

		await new Promise<void>((resolve, reject) => {
			client.on("open", () => resolve());
			client.on("error", reject);
		});

		client.on("message", (data) => {
			received.push(JSON.parse(String(data)));
		});

		// Wait briefly for initial presence.state, then create a doc to trigger live document.status
		await new Promise((r) => setTimeout(r, 80));
		await t.app.inject({
			method: "POST",
			url: `/api/v1/workspaces/${wsId}/documents`,
			headers: auth,
			payload: {
				title: "Live Doc",
				content: "Real-time ingestion event test content.",
			},
		});
		await t.app.jobs.drain();
		await new Promise((r) => setTimeout(r, 100));

		client.close();
		expect(received.some((m) => m.type === "presence.state")).toBe(true);
		expect(
			received.some(
				(m) => m.type === "document.status" && m.payload?.status === "ready",
			),
		).toBe(true);
	});

	it("enforces token-bucket rate limits with HTTP 429 and Retry-After", async () => {
		const strict = await createTestApp({
			config: { RATE_LIMIT_CAPACITY: 2, RATE_LIMIT_REFILL_PER_SEC: 0.1 },
		});
		try {
			const res = await strict.app.inject({
				method: "POST",
				url: "/api/v1/auth/signup",
				payload: {
					email: "burst@test.dev",
					name: "Burst",
					password: "Password123!",
				},
			});
			const token = res.json().accessToken as string;

			const r1 = await strict.app.inject({
				method: "GET",
				url: "/api/v1/auth/me",
				headers: { authorization: `Bearer ${token}` },
			});
			const r2 = await strict.app.inject({
				method: "GET",
				url: "/api/v1/auth/me",
				headers: { authorization: `Bearer ${token}` },
			});
			const r3 = await strict.app.inject({
				method: "GET",
				url: "/api/v1/auth/me",
				headers: { authorization: `Bearer ${token}` },
			});

			expect(r1.statusCode).toBe(200);
			expect(r2.statusCode).toBe(200);
			expect(r3.statusCode).toBe(429);
			expect(r3.headers["retry-after"]).toBeTruthy();
		} finally {
			await strict.close();
		}
	});
});
