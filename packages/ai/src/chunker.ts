export interface TextChunk {
	index: number;
	content: string;
	tokenCount: number;
}

export interface ChunkOptions {
	maxChars?: number;
	overlapChars?: number;
}

/** Rough GPT/BPE token approximation (~4 chars per token in English). */
export function estimateTokens(text: string): number {
	return Math.max(1, Math.ceil(text.trim().length / 4));
}

/**
 * Paragraph- and sentence-aware recursive text chunker with sliding overlap.
 * Keeps semantic boundaries intact so RAG retrieval returns coherent passages.
 */
export function chunkText(
	input: string,
	opts: ChunkOptions = {},
): TextChunk[] {
	const maxChars = opts.maxChars ?? 1000;
	const overlapChars = Math.min(opts.overlapChars ?? 150, Math.floor(maxChars / 2));

	const cleaned = input.replace(/\r\n/g, "\n").trim();
	if (!cleaned) return [];

	const paragraphs = cleaned
		.split(/\n{2,}/)
		.map((p) => p.trim())
		.filter(Boolean);

	const units: string[] = [];
	for (const para of paragraphs) {
		if (para.length <= maxChars) {
			units.push(para);
		} else {
			// Split oversized paragraphs on sentence boundaries
			const sentences = para.split(/(?<=[.!?])\s+/);
			for (const s of sentences) {
				if (s.length <= maxChars) {
					units.push(s);
				} else {
					// Hard-split very long unbroken strings
					for (let i = 0; i < s.length; i += maxChars - overlapChars) {
						units.push(s.slice(i, i + maxChars));
					}
				}
			}
		}
	}

	const chunks: TextChunk[] = [];
	let buffer = "";

	const flush = () => {
		const trimmed = buffer.trim();
		if (trimmed) {
			chunks.push({
				index: chunks.length,
				content: trimmed,
				tokenCount: estimateTokens(trimmed),
			});
		}
	};

	for (const unit of units) {
		const candidate = buffer ? `${buffer}\n\n${unit}` : unit;
		if (candidate.length <= maxChars) {
			buffer = candidate;
		} else {
			flush();
			const tail =
				overlapChars > 0 && buffer.length > overlapChars
					? buffer.slice(buffer.length - overlapChars).trim()
					: "";
			buffer = tail ? `${tail}\n\n${unit}` : unit;
			if (buffer.length > maxChars) {
				buffer = unit.slice(0, maxChars);
			}
		}
	}
	flush();

	return chunks;
}
