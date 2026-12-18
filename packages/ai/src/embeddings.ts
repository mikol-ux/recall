import { retryWithBackoff } from "@recall/shared";

export interface EmbeddingProvider {
	readonly model: string;
	readonly dimensions: number;
	embed(texts: string[]): Promise<number[][]>;
}

export function cosineSimilarity(a: number[], b: number[]): number {
	const len = Math.min(a.length, b.length);
	if (len === 0) return 0;
	let dot = 0;
	let normA = 0;
	let normB = 0;
	for (let i = 0; i < len; i++) {
		const av = a[i] ?? 0;
		const bv = b[i] ?? 0;
		dot += av * bv;
		normA += av * av;
		normB += bv * bv;
	}
	if (normA === 0 || normB === 0) return 0;
	return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function fnv1a(str: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < str.length; i++) {
		hash ^= str.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

/**
 * Deterministic, zero-dependency feature-hashing embedder.
 * Produces normalized 128-dim vectors from unigrams, bigrams, and character trigrams
 * so semantic/lexical similarity search works reliably offline and in CI tests.
 */
export class LocalHashEmbeddingProvider implements EmbeddingProvider {
	readonly model = "local-hash-v1";
	readonly dimensions = 128;

	async embed(texts: string[]): Promise<number[][]> {
		return texts.map((text) => this.embedOne(text));
	}

	private embedOne(text: string): number[] {
		const vec = new Array<number>(this.dimensions).fill(0);
		const tokens = text
			.toLowerCase()
			.replace(/[^a-z0-9\s]/g, " ")
			.split(/\s+/)
			.filter((t) => t.length >= 2);

		const addFeature = (feat: string, weight: number) => {
			const h = fnv1a(feat);
			const idx = h % this.dimensions;
			const sign = (h & 1) === 0 ? 1 : -1;
			vec[idx] = (vec[idx] ?? 0) + sign * weight;
		};

		for (let i = 0; i < tokens.length; i++) {
			const tok = tokens[i]!;
			addFeature(`w:${tok}`, 2.0);
			if (i + 1 < tokens.length) {
				addFeature(`bg:${tok}_${tokens[i + 1]!}`, 1.5);
			}
			// Character trigrams capture morphological similarity (e.g. deploy/deployment)
			for (let j = 0; j <= tok.length - 3; j++) {
				addFeature(`c3:${tok.slice(j, j + 3)}`, 0.5);
			}
		}

		let norm = 0;
		for (const v of vec) norm += v * v;
		norm = Math.sqrt(norm);
		if (norm > 0) {
			for (let i = 0; i < vec.length; i++) {
				vec[i] = Number(((vec[i] ?? 0) / norm).toFixed(6));
			}
		}
		return vec;
	}
}

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
	readonly model: string;
	readonly dimensions: number;

	constructor(
		private readonly apiKey: string,
		model = "text-embedding-3-small",
		dimensions = 1536,
		private readonly baseUrl = "https://api.openai.com/v1",
	) {
		this.model = model;
		this.dimensions = dimensions;
	}

	async embed(texts: string[]): Promise<number[][]> {
		if (texts.length === 0) return [];
		return retryWithBackoff(
			async () => {
				const res = await fetch(`${this.baseUrl}/embeddings`, {
					method: "POST",
					headers: {
						authorization: `Bearer ${this.apiKey}`,
						"content-type": "application/json",
					},
					body: JSON.stringify({ model: this.model, input: texts }),
					signal: AbortSignal.timeout(20_000),
				});
				if (!res.ok) {
					const body = await res.text();
					throw new Error(`OpenAI embeddings failed (${res.status}): ${body}`);
				}
				const data = (await res.json()) as {
					data: Array<{ embedding: number[]; index: number }>;
				};
				return data.data
					.sort((a, b) => a.index - b.index)
					.map((d) => d.embedding);
			},
			{ maxAttempts: 3, baseDelayMs: 300 },
		);
	}
}

export class OllamaEmbeddingProvider implements EmbeddingProvider {
	readonly model: string;
	readonly dimensions: number;

	constructor(
		private readonly baseUrl = "http://localhost:11434",
		model = "nomic-embed-text",
		dimensions = 768,
	) {
		this.model = model;
		this.dimensions = dimensions;
	}

	async embed(texts: string[]): Promise<number[][]> {
		if (texts.length === 0) return [];
		const res = await fetch(`${this.baseUrl}/api/embed`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ model: this.model, input: texts }),
			signal: AbortSignal.timeout(30_000),
		});
		if (!res.ok) {
			throw new Error(`Ollama embed failed (${res.status}): ${await res.text()}`);
		}
		const data = (await res.json()) as { embeddings: number[][] };
		return data.embeddings;
	}
}
