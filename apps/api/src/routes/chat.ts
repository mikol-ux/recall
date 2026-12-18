import { buildRagMessages, type ChatTurn } from "@recall/ai";
import type { CitationItem } from "@recall/db";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { z } from "zod";
import { AppError } from "../error.js";
import { assertWorkspaceAccess, requireAuth } from "../services/auth.js";
import { hybridRetrieveChunks } from "../services/retrieval.js";

const WorkspaceParamsSchema = z.object({ workspaceId: z.string().uuid() });
const SessionParamsSchema = z.object({ sessionId: z.string().uuid() });

const CreateSessionSchema = z.object({
	title: z.string().trim().min(1).max(160).default("New Chat"),
});

const ChatRequestSchema = z.object({
	question: z.string().trim().min(1).max(4000),
	sessionId: z.string().uuid().optional(),
	topK: z.number().int().min(1).max(15).default(5),
	stream: z.boolean().default(false),
});

export async function chatRoutes(app: FastifyInstance) {
	app.post(
		"/api/v1/workspaces/:workspaceId/chat/sessions",
		{
			preHandler: requireAuth,
			schema: { tags: ["RAG Chat"], summary: "Create a chat session" },
		},
		async (req, rep) => {
			const { workspaceId } = WorkspaceParamsSchema.parse(req.params);
			const body = CreateSessionSchema.parse(req.body ?? {});
			const access = await assertWorkspaceAccess(
				app.db,
				req.principal!,
				workspaceId,
				"member",
			);

			const session = await app.db
				.insertInto("chat_sessions")
				.values({
					workspace_id: workspaceId,
					organization_id: access.organizationId,
					user_id: req.principal!.userId,
					title: body.title,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			return rep.status(201).send(session);
		},
	);

	app.get(
		"/api/v1/workspaces/:workspaceId/chat/sessions",
		{
			preHandler: requireAuth,
			schema: { tags: ["RAG Chat"], summary: "List chat sessions in a workspace" },
		},
		async (req) => {
			const { workspaceId } = WorkspaceParamsSchema.parse(req.params);
			await assertWorkspaceAccess(app.db, req.principal!, workspaceId, "member");

			const items = await app.dbRead
				.selectFrom("chat_sessions")
				.selectAll()
				.where("workspace_id", "=", workspaceId)
				.orderBy("created_at", "desc")
				.limit(50)
				.execute();

			return { items };
		},
	);

	app.get(
		"/api/v1/chat/sessions/:sessionId/messages",
		{
			preHandler: requireAuth,
			schema: { tags: ["RAG Chat"], summary: "Get chat history for a session" },
		},
		async (req) => {
			const { sessionId } = SessionParamsSchema.parse(req.params);
			const session = await app.dbRead
				.selectFrom("chat_sessions")
				.select(["id", "workspace_id"])
				.where("id", "=", sessionId)
				.executeTakeFirst();

			if (!session) throw AppError.notFound("Chat session");
			await assertWorkspaceAccess(
				app.db,
				req.principal!,
				session.workspace_id,
				"member",
			);

			const items = await app.dbRead
				.selectFrom("chat_messages")
				.selectAll()
				.where("session_id", "=", sessionId)
				.orderBy("created_at", "asc")
				.execute();

			return { items };
		},
	);

	// Grounded RAG chat with SSE streaming, citations, semantic cache, and token quotas
	app.post(
		"/api/v1/workspaces/:workspaceId/chat",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["RAG Chat"],
				summary: "Ask a question over workspace documents (JSON or SSE streaming)",
			},
		},
		async (req, rep) => {
			const { workspaceId } = WorkspaceParamsSchema.parse(req.params);
			const body = ChatRequestSchema.parse(req.body);
			const access = await assertWorkspaceAccess(
				app.db,
				req.principal!,
				workspaceId,
				"member",
			);

			// 1. Enforce per-organization daily LLM token quota
			const org = await app.db
				.selectFrom("organizations")
				.select(["id", "daily_token_quota"])
				.where("id", "=", access.organizationId)
				.executeTakeFirstOrThrow();

			const used = await app.db
				.selectFrom("usage_events")
				.select(
					sql<number>`coalesce(sum(prompt_tokens + completion_tokens), 0)::int`.as(
						"tokens",
					),
				)
				.where("organization_id", "=", access.organizationId)
				.where("created_at", ">=", sql<Date>`now() - interval '24 hours'`)
				.executeTakeFirstOrThrow();

			if (used.tokens >= org.daily_token_quota) {
				throw AppError.tooManyRequests("Daily organization LLM token quota exceeded", {
					usedTokens: used.tokens,
					dailyQuota: org.daily_token_quota,
				});
			}

			// 2. Ensure chat session exists
			let sessionId = body.sessionId;
			if (!sessionId) {
				const created = await app.db
					.insertInto("chat_sessions")
					.values({
						workspace_id: workspaceId,
						organization_id: access.organizationId,
						user_id: req.principal!.userId,
						title: body.question.slice(0, 80),
					})
					.returning("id")
					.executeTakeFirstOrThrow();
				sessionId = created.id;
			} else {
				const existing = await app.db
					.selectFrom("chat_sessions")
					.select(["id", "workspace_id"])
					.where("id", "=", sessionId)
					.executeTakeFirst();
				if (!existing || existing.workspace_id !== workspaceId) {
					throw AppError.notFound("Chat session");
				}
			}

			// Load recent history
			const priorRows = await app.dbRead
				.selectFrom("chat_messages")
				.select(["role", "content"])
				.where("session_id", "=", sessionId)
				.orderBy("created_at", "asc")
				.limit(10)
				.execute();

			const history: ChatTurn[] = priorRows.map((r) => ({
				role: r.role,
				content: r.content,
			}));

			// Save user turn
			await app.db
				.insertInto("chat_messages")
				.values({
					session_id: sessionId,
					role: "user",
					content: body.question,
					citations: JSON.stringify([]),
				})
				.execute();

			// 3. Hybrid retrieval + semantic cache lookup
			const { chunks, queryEmbedding } = await hybridRetrieveChunks(
				app.dbRead,
				app.ai,
				workspaceId,
				body.question,
				body.topK,
			);

			const wantsStream =
				body.stream ||
				String(req.headers.accept ?? "").includes("text/event-stream");

			const cached =
				history.length === 0
					? await app.semanticCache.lookup(workspaceId, queryEmbedding)
					: null;

			if (cached) {
				app.metrics.cacheHitsTotal.inc({ namespace: "semantic_chat" });
				const citations = cached.citations as CitationItem[];

				await app.db
					.insertInto("chat_messages")
					.values({
						session_id: sessionId,
						role: "assistant",
						content: cached.answer,
						citations: JSON.stringify(citations),
						model: `${cached.model} (cached)`,
					})
					.execute();

				if (wantsStream) {
					rep.raw.writeHead(200, {
						"content-type": "text/event-stream; charset=utf-8",
						"cache-control": "no-cache, no-transform",
						connection: "keep-alive",
					});
					rep.raw.write(
						`event: meta\ndata: ${JSON.stringify({ sessionId, cached: true, citations })}\n\n`,
					);
					rep.raw.write(
						`event: token\ndata: ${JSON.stringify({ token: cached.answer })}\n\n`,
					);
					rep.raw.write(
						`event: done\ndata: ${JSON.stringify({ sessionId, model: cached.model, cached: true })}\n\n`,
					);
					rep.raw.end();
					return rep;
				}

				return {
					sessionId,
					answer: cached.answer,
					citations,
					model: cached.model,
					cached: true,
				};
			}

			app.metrics.cacheMissesTotal.inc({ namespace: "semantic_chat" });

			// 4. Build grounded RAG prompt and stream/collect completion
			const { messages, usedContexts } = buildRagMessages(
				body.question,
				chunks,
				history,
			);

			const citations: CitationItem[] = usedContexts.map((c, idx) => ({
				index: idx + 1,
				chunkId: c.chunkId,
				documentId: c.documentId,
				documentTitle: c.documentTitle,
				score: c.score,
				excerpt: c.content.slice(0, 220),
			}));

			let fullAnswer = "";
			let model = app.ai.llm.primaryModel;
			let promptTokens = 0;
			let completionTokens = 0;
			let estimatedCostUsd = 0;

			if (wantsStream) {
				rep.raw.writeHead(200, {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-cache, no-transform",
					connection: "keep-alive",
					"x-accel-buffering": "no",
				});
				rep.raw.write(
					`event: meta\ndata: ${JSON.stringify({ sessionId, cached: false, citations })}\n\n`,
				);
			}

			for await (const ev of app.ai.llm.streamChat({
				messages,
				contexts: usedContexts,
				question: body.question,
			})) {
				if (ev.type === "token" && ev.token) {
					fullAnswer += ev.token;
					if (wantsStream) {
						rep.raw.write(
							`event: token\ndata: ${JSON.stringify({ token: ev.token })}\n\n`,
						);
					}
				} else if (ev.type === "done") {
					model = ev.model ?? model;
					promptTokens = ev.promptTokens ?? 0;
					completionTokens = ev.completionTokens ?? 0;
					estimatedCostUsd = ev.estimatedCostUsd ?? 0;
				}
			}

			// 5. Persist assistant message + usage event + semantic cache + realtime event
			const savedMessage = await app.db
				.insertInto("chat_messages")
				.values({
					session_id: sessionId,
					role: "assistant",
					content: fullAnswer,
					citations: JSON.stringify(citations),
					model,
					prompt_tokens: promptTokens,
					completion_tokens: completionTokens,
					estimated_cost_usd: estimatedCostUsd,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			await app.db
				.insertInto("usage_events")
				.values({
					organization_id: access.organizationId,
					workspace_id: workspaceId,
					event_type: "rag.chat",
					model,
					prompt_tokens: promptTokens,
					completion_tokens: completionTokens,
					cost_usd: estimatedCostUsd,
				})
				.execute();

			app.metrics.llmTokensTotal.inc(
				{
					organization_id: access.organizationId,
					model,
					direction: "prompt",
				},
				promptTokens,
			);
			app.metrics.llmTokensTotal.inc(
				{
					organization_id: access.organizationId,
					model,
					direction: "completion",
				},
				completionTokens,
			);
			if (estimatedCostUsd > 0) {
				app.metrics.llmCostUsdTotal.inc(
					{ organization_id: access.organizationId, model },
					estimatedCostUsd,
				);
			}

			if (history.length === 0 && usedContexts.length > 0) {
				await app.semanticCache.store(workspaceId, {
					question: body.question,
					embedding: queryEmbedding,
					answer: fullAnswer,
					citations,
					model,
				});
			}

			await app.realtime.publish({
				type: "chat.message",
				organizationId: access.organizationId,
				workspaceId,
				payload: {
					sessionId,
					messageId: savedMessage.id,
					role: "assistant",
				},
				timestamp: new Date().toISOString(),
			});

			if (wantsStream) {
				rep.raw.write(
					`event: done\ndata: ${JSON.stringify({
						sessionId,
						messageId: savedMessage.id,
						model,
						usage: { promptTokens, completionTokens, estimatedCostUsd },
					})}\n\n`,
				);
				rep.raw.end();
				return rep;
			}

			return {
				sessionId,
				messageId: savedMessage.id,
				answer: fullAnswer,
				citations,
				model,
				cached: false,
				usage: { promptTokens, completionTokens, estimatedCostUsd },
			};
		},
	);
}
