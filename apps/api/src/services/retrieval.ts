import {
	type AiServices,
	cosineSimilarity,
	type RetrievedChunk,
} from "@recall/ai";
import type { DB } from "@recall/db";
import { type Kysely, sql } from "kysely";

/**
 * Hybrid retrieval combining:
 *  1) PostgreSQL full-text search (`tsvector` + GIN index)
 *  2) Vector cosine similarity over chunk embeddings
 *
 * Weighted blend (0.65 vector + 0.35 lexical) captures both exact keywords
 * (e.g., error codes, product names) and semantic paraphrases.
 */
export async function hybridRetrieveChunks(
	db: Kysely<DB>,
	ai: AiServices,
	workspaceId: string,
	query: string,
	topK = 5,
): Promise<{ chunks: RetrievedChunk[]; queryEmbedding: number[] }> {
	const [queryEmbedding = []] = await ai.embeddings.embed([query]);

	const rows = await db
		.selectFrom("document_chunks")
		.innerJoin("documents", "documents.id", "document_chunks.document_id")
		.select([
			"document_chunks.id as chunkId",
			"document_chunks.document_id as documentId",
			"documents.title as documentTitle",
			"document_chunks.chunk_index as chunkIndex",
			"document_chunks.content as content",
			"document_chunks.embedding as embedding",
			sql<number>`ts_rank_cd(document_chunks.search_vector, websearch_to_tsquery('english', ${query}))`.as(
				"ftsRank",
			),
		])
		.where("document_chunks.workspace_id", "=", workspaceId)
		.where("documents.status", "=", "ready")
		.limit(200)
		.execute();

	if (rows.length === 0) {
		return { chunks: [], queryEmbedding };
	}

	const maxFts = Math.max(
		0.0001,
		...rows.map((r) => Number(r.ftsRank ?? 0)),
	);

	const scored: RetrievedChunk[] = rows.map((row) => {
		const vecScore = Math.max(0, cosineSimilarity(queryEmbedding, row.embedding));
		const ftsScore = Number(row.ftsRank ?? 0) / maxFts;
		const combined = 0.65 * vecScore + 0.35 * ftsScore;
		return {
			chunkId: row.chunkId,
			documentId: row.documentId,
			documentTitle: row.documentTitle,
			chunkIndex: row.chunkIndex,
			content: row.content,
			score: Number(combined.toFixed(4)),
		};
	});

	scored.sort((a, b) => b.score - a.score);
	return {
		chunks: scored.filter((c) => c.score > 0.05).slice(0, topK),
		queryEmbedding,
	};
}
