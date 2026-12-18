import { CircuitBreaker, retryWithBackoff } from "@recall/shared";
import { estimateTokens } from "./chunker.js";

export interface ChatTurn {
	role: "system" | "user" | "assistant";
	content: string;
}

export interface RetrievedChunk {
	chunkId: string;
	documentId: string;
	documentTitle: string;
	chunkIndex: number;
	content: string;
	score: number;
}

export interface ChatStreamEvent {
	type: "token" | "done";
	token?: string;
	model?: string;
	promptTokens?: number;
	completionTokens?: number;
	estimatedCostUsd?: number;
}

export interface LlmChatRequest {
	messages: ChatTurn[];
	contexts: RetrievedChunk[];
	question: string;
}

export interface LlmProvider {
	readonly name: string;
	readonly model: string;
	streamChat(req: LlmChatRequest): AsyncIterable<ChatStreamEvent>;
}

/**
 * Builds grounded RAG messages while respecting a context-window token budget.
 */
export function buildRagMessages(
	question: string,
	contexts: RetrievedChunk[],
	history: ChatTurn[] = [],
	maxContextTokens = 3000,
): { messages: ChatTurn[]; usedContexts: RetrievedChunk[]; promptTokens: number } {
	const usedContexts: RetrievedChunk[] = [];
	let budget = maxContextTokens;

	const contextBlocks: string[] = [];
	for (const ctx of contexts) {
		const block = `[${usedContexts.length + 1}] (Document: ${ctx.documentTitle})\n${ctx.content}`;
		const cost = estimateTokens(block);
		if (cost > budget && usedContexts.length > 0) break;
		budget -= cost;
		usedContexts.push(ctx);
		contextBlocks.push(block);
	}

	const systemPrompt = [
		"You are Recall, a grounded enterprise knowledge assistant.",
		"Answer the user's question using ONLY the provided context passages.",
		"Cite sources inline using bracketed numbers like [1] or [2].",
		"If the provided context does not contain enough information, explicitly state that.",
		"",
		contextBlocks.length > 0
			? `Context:\n${contextBlocks.join("\n\n")}`
			: "Context: (No matching documents were found in this workspace.)",
	].join("\n");

	const recentHistory = history.slice(-6);
	const messages: ChatTurn[] = [
		{ role: "system", content: systemPrompt },
		...recentHistory,
		{ role: "user", content: question },
	];

	const promptTokens = messages.reduce(
		(acc, m) => acc + estimateTokens(m.content),
		0,
	);

	return { messages, usedContexts, promptTokens };
}

/**
 * Grounded local extractive provider. Synthesizes cited answers directly from
 * retrieved chunks and streams token-by-token so RAG, SSE streaming, citations,
 * and token accounting work reliably with zero external API keys.
 */
export class LocalGroundedChatProvider implements LlmProvider {
	readonly name = "local-grounded";
	readonly model = "recall-local-extractive-v1";

	async *streamChat(req: LlmChatRequest): AsyncIterable<ChatStreamEvent> {
		const promptTokens = req.messages.reduce(
			(acc, m) => acc + estimateTokens(m.content),
			0,
		);

		let answer: string;
		if (req.contexts.length === 0) {
			answer =
				"I could not find relevant passages in this workspace to answer your question. Try uploading or ingesting documents first.";
		} else {
			const qTerms = new Set(
				req.question
					.toLowerCase()
					.replace(/[^a-z0-9\s]/g, " ")
					.split(/\s+/)
					.filter((w) => w.length >= 3),
			);

			const snippets = req.contexts.slice(0, 3).map((ctx, i) => {
				const sentences = ctx.content
					.split(/(?<=[.!?])\s+/)
					.map((s) => s.trim())
					.filter(Boolean);

				// Pick the sentence with highest keyword overlap to the question
				let best = sentences[0] ?? ctx.content.slice(0, 240);
				let bestOverlap = -1;
				for (const s of sentences) {
					const words = s.toLowerCase().split(/\W+/);
					let overlap = 0;
					for (const w of words) if (qTerms.has(w)) overlap++;
					if (overlap > bestOverlap) {
						bestOverlap = overlap;
						best = s;
					}
				}
				return `${best} [${i + 1}]`;
			});

			answer = `Based on your workspace documents:\n\n${snippets.join("\n\n")}`;
		}

		const tokens = answer.match(/\S+\s*/g) ?? [answer];
		for (const token of tokens) {
			yield { type: "token", token };
		}

		const completionTokens = estimateTokens(answer);
		yield {
			type: "done",
			model: this.model,
			promptTokens,
			completionTokens,
			estimatedCostUsd: 0,
		};
	}
}

export class OpenAIChatProvider implements LlmProvider {
	readonly name = "openai";
	readonly model: string;

	constructor(
		private readonly apiKey: string,
		model = "gpt-4o-mini",
		private readonly baseUrl = "https://api.openai.com/v1",
	) {
		this.model = model;
	}

	async *streamChat(req: LlmChatRequest): AsyncIterable<ChatStreamEvent> {
		const res = await fetch(`${this.baseUrl}/chat/completions`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${this.apiKey}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				model: this.model,
				messages: req.messages,
				stream: true,
				stream_options: { include_usage: true },
			}),
			signal: AbortSignal.timeout(45_000),
		});

		if (!res.ok || !res.body) {
			throw new Error(`OpenAI chat failed (${res.status}): ${await res.text()}`);
		}

		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buf = "";
		let completionText = "";
		let promptTokens = req.messages.reduce(
			(a, m) => a + estimateTokens(m.content),
			0,
		);
		let completionTokens = 0;

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buf += decoder.decode(value, { stream: true });
			const lines = buf.split("\n");
			buf = lines.pop() ?? "";

			for (const line of lines) {
				const trimmed = line.trim();
				if (!trimmed.startsWith("data:")) continue;
				const data = trimmed.slice(5).trim();
				if (data === "[DONE]") continue;
				try {
					const parsed = JSON.parse(data) as {
						choices?: Array<{ delta?: { content?: string } }>;
						usage?: { prompt_tokens?: number; completion_tokens?: number };
					};
					const delta = parsed.choices?.[0]?.delta?.content;
					if (delta) {
						completionText += delta;
						yield { type: "token", token: delta };
					}
					if (parsed.usage?.prompt_tokens) promptTokens = parsed.usage.prompt_tokens;
					if (parsed.usage?.completion_tokens) {
						completionTokens = parsed.usage.completion_tokens;
					}
				} catch {
					// ignore malformed SSE chunk
				}
			}
		}

		if (completionTokens === 0) completionTokens = estimateTokens(completionText);
		// gpt-4o-mini rough pricing: $0.15/1M input, $0.60/1M output
		const estimatedCostUsd =
			(promptTokens / 1_000_000) * 0.15 + (completionTokens / 1_000_000) * 0.6;

		yield {
			type: "done",
			model: this.model,
			promptTokens,
			completionTokens,
			estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
		};
	}
}

export class OllamaChatProvider implements LlmProvider {
	readonly name = "ollama";
	readonly model: string;

	constructor(
		private readonly baseUrl = "http://localhost:11434",
		model = "llama3.2",
	) {
		this.model = model;
	}

	async *streamChat(req: LlmChatRequest): AsyncIterable<ChatStreamEvent> {
		const res = await fetch(`${this.baseUrl}/api/chat`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				model: this.model,
				messages: req.messages,
				stream: true,
			}),
			signal: AbortSignal.timeout(60_000),
		});
		if (!res.ok || !res.body) {
			throw new Error(`Ollama chat failed (${res.status}): ${await res.text()}`);
		}

		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buf = "";
		let completionText = "";

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buf += decoder.decode(value, { stream: true });
			const lines = buf.split("\n");
			buf = lines.pop() ?? "";
			for (const line of lines) {
				if (!line.trim()) continue;
				try {
					const parsed = JSON.parse(line) as { message?: { content?: string } };
					const delta = parsed.message?.content;
					if (delta) {
						completionText += delta;
						yield { type: "token", token: delta };
					}
				} catch {
					// ignore
				}
			}
		}

		const promptTokens = req.messages.reduce(
			(a, m) => a + estimateTokens(m.content),
			0,
		);
		yield {
			type: "done",
			model: this.model,
			promptTokens,
			completionTokens: estimateTokens(completionText),
			estimatedCostUsd: 0,
		};
	}
}

/**
 * Wraps primary + fallback LLM providers with a CircuitBreaker and retry logic
 * so upstream timeouts or 429s degrade gracefully instead of crashing chat.
 */
export class ResilientLlmClient {
	private readonly breaker: CircuitBreaker;

	constructor(
		private readonly primary: LlmProvider,
		private readonly fallback: LlmProvider = new LocalGroundedChatProvider(),
		breakerOptions?: { failureThreshold?: number; resetTimeoutMs?: number },
	) {
		this.breaker = new CircuitBreaker({
			name: `llm:${primary.name}`,
			failureThreshold: breakerOptions?.failureThreshold ?? 3,
			resetTimeoutMs: breakerOptions?.resetTimeoutMs ?? 30_000,
		});
	}

	get primaryModel(): string {
		return this.primary.model;
	}

	get circuitState() {
		return this.breaker.getState();
	}

	async *streamChat(req: LlmChatRequest): AsyncIterable<ChatStreamEvent> {
		let yieldedAnyToken = false;
		try {
			const events = await this.breaker.execute(() =>
				retryWithBackoff(
					async () => {
						const collected: ChatStreamEvent[] = [];
						for await (const ev of this.primary.streamChat(req)) {
							collected.push(ev);
						}
						return collected;
					},
					{ maxAttempts: 2, baseDelayMs: 100 },
				),
			);
			for (const ev of events) {
				if (ev.type === "token") yieldedAnyToken = true;
				yield ev;
			}
			return;
		} catch (err) {
			if (yieldedAnyToken || this.primary === this.fallback) {
				throw err;
			}
			// Graceful fallback when primary provider fails or circuit is open
			for await (const ev of this.fallback.streamChat(req)) {
				yield ev;
			}
		}
	}
}
