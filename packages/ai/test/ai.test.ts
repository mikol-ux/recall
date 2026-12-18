import { describe, expect, it } from "vitest";
import {
	buildRagMessages,
	chunkText,
	cosineSimilarity,
	LocalGroundedChatProvider,
	LocalHashEmbeddingProvider,
	type LlmProvider,
	ResilientLlmClient,
} from "../src/index.js";

describe("chunkText", () => {
	it("splits long text along paragraph and sentence boundaries with overlap", () => {
		const text = Array.from(
			{ length: 12 },
			(_, i) =>
				`Paragraph ${i + 1}. Distributed caching reduces database read latency significantly.`,
		).join("\n\n");

		const chunks = chunkText(text, { maxChars: 220, overlapChars: 40 });
		expect(chunks.length).toBeGreaterThan(2);
		expect(chunks[0]!.index).toBe(0);
		expect(chunks[0]!.tokenCount).toBeGreaterThan(0);
	});
});

describe("LocalHashEmbeddingProvider", () => {
	it("ranks semantically related texts closer than unrelated ones", async () => {
		const embedder = new LocalHashEmbeddingProvider();
		const [q, rel, unref] = await embedder.embed([
			"Postgres B-tree indexing and query optimization",
			"How B-tree indexes accelerate PostgreSQL queries",
			"Chocolate cake baking temperature and flour recipe",
		]);

		expect(cosineSimilarity(q!, rel!)).toBeGreaterThan(
			cosineSimilarity(q!, unref!),
		);
	});
});

describe("RAG prompt & ResilientLlmClient", () => {
	it("respects context token budgets and falls back cleanly on primary outage", async () => {
		const contexts = [
			{
				chunkId: "c1",
				documentId: "d1",
				documentTitle: "Runbook",
				chunkIndex: 0,
				content:
					"PgBouncer runs in transaction pooling mode to multiplex API connections.",
				score: 0.92,
			},
		];

		const built = buildRagMessages("How does PgBouncer run?", contexts);
		expect(built.usedContexts).toHaveLength(1);
		expect(built.messages[0]!.content).toContain("[1] (Document: Runbook)");

		const brokenPrimary: LlmProvider = {
			name: "broken",
			model: "broken-v1",
			async *streamChat() {
				throw new Error("HTTP 429 Too Many Requests");
			},
		};

		const client = new ResilientLlmClient(
			brokenPrimary,
			new LocalGroundedChatProvider(),
		);
		let answer = "";
		for await (const ev of client.streamChat({
			messages: built.messages,
			contexts,
			question: "How does PgBouncer run?",
		})) {
			if (ev.type === "token" && ev.token) answer += ev.token;
		}
		expect(answer).toContain("PgBouncer");
		expect(answer).toContain("[1]");
	});
});
