import {
	decodeCursor,
	DocumentStatusSchema,
	encodeCursor,
	PaginationQuerySchema,
} from "@recall/shared";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { z } from "zod";
import { AppError } from "../error.js";
import {
	assertDocumentAccess,
	assertWorkspaceAccess,
	requireAuth,
} from "../services/auth.js";
import { hybridRetrieveChunks } from "../services/retrieval.js";

const WorkspaceParamsSchema = z.object({ workspaceId: z.string().uuid() });
const DocumentParamsSchema = z.object({ documentId: z.string().uuid() });

const CreateDocumentSchema = z.object({
	title: z.string().trim().min(1).max(200),
	content: z.string().max(2_000_000).default(""),
	mimeType: z.string().trim().min(1).max(100).default("text/markdown"),
	autoIngest: z.boolean().default(true),
});

const UploadUrlRequestSchema = z.object({
	title: z.string().trim().min(1).max(200),
	fileName: z.string().trim().min(1).max(200),
	mimeType: z.string().trim().min(1).max(100).default("text/plain"),
});

const UpdateDocumentSchema = z
	.object({
		title: z.string().trim().min(1).max(200),
		content: z.string().max(2_000_000),
		status: DocumentStatusSchema,
	})
	.partial()
	.refine((v) => Object.keys(v).length > 0, "Provide at least one field");

const ListDocumentsQuerySchema = PaginationQuerySchema.extend({
	status: DocumentStatusSchema.optional(),
});

const SearchQuerySchema = z.object({
	q: z.string().trim().min(1).max(500),
	limit: z.coerce.number().int().min(1).max(50).default(10),
});

export async function documentRoutes(app: FastifyInstance) {
	// Direct document creation + transactional outbox + async ingestion
	app.post(
		"/api/v1/workspaces/:workspaceId/documents",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Documents"],
				summary: "Create a document and enqueue async chunking/embedding",
			},
		},
		async (req, rep) => {
			const { workspaceId } = WorkspaceParamsSchema.parse(req.params);
			const body = CreateDocumentSchema.parse(req.body);
			const access = await assertWorkspaceAccess(
				app.db,
				req.principal!,
				workspaceId,
				"member",
			);

			const doc = await app.db.transaction().execute(async (trx) => {
				const created = await trx
					.insertInto("documents")
					.values({
						workspace_id: workspaceId,
						title: body.title,
						content: body.content,
						mime_type: body.mimeType,
						size_bytes: Buffer.byteLength(body.content, "utf8"),
						status: "pending",
					})
					.returningAll()
					.executeTakeFirstOrThrow();

				// Transactional outbox: guaranteed record even if Redis/queue is down
				await trx
					.insertInto("outbox_events")
					.values({
						aggregate_type: "document",
						aggregate_id: created.id,
						event_type: "document.uploaded",
						payload: JSON.stringify({
							documentId: created.id,
							workspaceId,
							organizationId: access.organizationId,
						}),
					})
					.execute();

				return created;
			});

			if (body.autoIngest && body.content.trim().length > 0) {
				await app.jobs.enqueueIngestion({
					documentId: doc.id,
					workspaceId,
					organizationId: access.organizationId,
				});
			}

			return rep.status(201).send(doc);
		},
	);

	// Presigned upload flow (S3 / MinIO in prod, local storage endpoint in dev)
	app.post(
		"/api/v1/workspaces/:workspaceId/documents/upload-url",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Documents"],
				summary: "Request a presigned upload URL for large files",
			},
		},
		async (req, rep) => {
			const { workspaceId } = WorkspaceParamsSchema.parse(req.params);
			const body = UploadUrlRequestSchema.parse(req.body);
			const access = await assertWorkspaceAccess(
				app.db,
				req.principal!,
				workspaceId,
				"member",
			);

			const safeFile = body.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
			const storageKey = `${access.organizationId}/${workspaceId}/${crypto.randomUUID()}-${safeFile}`;

			const doc = await app.db
				.insertInto("documents")
				.values({
					workspace_id: workspaceId,
					title: body.title,
					storage_key: storageKey,
					mime_type: body.mimeType,
					status: "pending",
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const presigned = await app.storage.getPresignedUploadUrl(
				storageKey,
				body.mimeType,
			);

			return rep.status(201).send({
				document: doc,
				...presigned,
			});
		},
	);

	// Local storage receiver for presigned uploads when S3/MinIO is not configured
	app.put(
		"/api/v1/uploads",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Documents"],
				summary: "Upload raw file content to local storage adapter",
			},
		},
		async (req, rep) => {
			const { key: storageKey } = z
				.object({ key: z.string().min(1) })
				.parse(req.query);
			const decodedKey = decodeURIComponent(storageKey);

			const doc = await app.db
				.selectFrom("documents")
				.select(["id", "workspace_id"])
				.where("storage_key", "=", decodedKey)
				.executeTakeFirst();

			if (!doc) throw AppError.notFound("Upload target");
			await assertWorkspaceAccess(
				app.db,
				req.principal!,
				doc.workspace_id,
				"member",
			);

			const rawBody =
				typeof req.body === "string"
					? req.body
					: Buffer.isBuffer(req.body)
						? req.body
						: JSON.stringify(req.body ?? "");

			await app.storage.putObject(decodedKey, rawBody);
			return rep.status(200).send({ uploaded: true, storageKey: decodedKey });
		},
	);

	// Explicitly trigger/re-trigger ingestion (e.g. after uploading to S3/MinIO)
	app.post(
		"/api/v1/documents/:documentId/ingest",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Documents"],
				summary: "Trigger asynchronous ingestion for a document",
			},
		},
		async (req, rep) => {
			const { documentId } = DocumentParamsSchema.parse(req.params);
			const access = await assertDocumentAccess(
				app.db,
				req.principal!,
				documentId,
				"member",
			);

			await app.jobs.enqueueIngestion({
				documentId,
				workspaceId: access.workspaceId,
				organizationId: access.organizationId,
				attemptId: crypto.randomUUID(),
			});

			return rep.status(202).send({ queued: true, documentId });
		},
	);

	// Cursor-paginated document list (served from read replica)
	app.get(
		"/api/v1/workspaces/:workspaceId/documents",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Documents"],
				summary: "List workspace documents with keyset cursor pagination",
			},
		},
		async (req) => {
			const { workspaceId } = WorkspaceParamsSchema.parse(req.params);
			const { limit, cursor, status } = ListDocumentsQuerySchema.parse(
				req.query,
			);
			await assertWorkspaceAccess(app.db, req.principal!, workspaceId, "member");

			let q = app.dbRead
				.selectFrom("documents")
				.select([
					"id",
					"workspace_id",
					"title",
					"status",
					"mime_type",
					"size_bytes",
					"created_at",
					"lastupdated",
				])
				.select(
					sql<string>`to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
						"cursor_ts",
					),
				)
				.where("workspace_id", "=", workspaceId)
				.orderBy("created_at", "desc")
				.orderBy("id", "desc")
				.limit(limit + 1);

			if (status) {
				q = q.where("status", "=", status);
			}
			if (cursor) {
				const c = decodeCursor(cursor);
				q = q.where(
					sql<boolean>`(created_at, id) < (${c.createdAt}::timestamptz, ${c.id}::uuid)`,
				);
			}

			const rows = await q.execute();
			const hasMore = rows.length > limit;
			const page = hasMore ? rows.slice(0, limit) : rows;
			const last = page.at(-1);
			const items = page.map(({ cursor_ts: _, ...doc }) => doc);

			return {
				items,
				nextCursor: hasMore && last ? encodeCursor(last) : null,
			};
		},
	);

	// Hybrid search (Postgres tsvector FTS + chunk vector cosine similarity)
	app.get(
		"/api/v1/workspaces/:workspaceId/documents/search",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Documents"],
				summary: "Hybrid full-text + vector semantic search across a workspace",
			},
		},
		async (req) => {
			const { workspaceId } = WorkspaceParamsSchema.parse(req.params);
			const { q, limit } = SearchQuerySchema.parse(req.query);
			await assertWorkspaceAccess(app.db, req.principal!, workspaceId, "member");

			const { chunks } = await hybridRetrieveChunks(
				app.dbRead,
				app.ai,
				workspaceId,
				q,
				limit,
			);

			return { query: q, results: chunks };
		},
	);

	app.get(
		"/api/v1/documents/:documentId",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Documents"],
				summary: "Get a single document (cache-aside)",
			},
		},
		async (req) => {
			const { documentId } = DocumentParamsSchema.parse(req.params);
			await assertDocumentAccess(app.db, req.principal!, documentId, "member");

			const cacheKey = `doc:${documentId}`;
			const cached = await app.cache.get<Record<string, unknown>>(cacheKey);
			if (cached) {
				app.metrics.cacheHitsTotal.inc({ namespace: "document" });
				return cached;
			}

			app.metrics.cacheMissesTotal.inc({ namespace: "document" });
			const doc = await app.dbRead
				.selectFrom("documents")
				.selectAll()
				.where("id", "=", documentId)
				.executeTakeFirst();

			if (!doc) throw AppError.notFound("Document");
			await app.cache.set(cacheKey, doc, 60);
			return doc;
		},
	);

	app.patch(
		"/api/v1/documents/:documentId",
		{
			preHandler: requireAuth,
			schema: { tags: ["Documents"], summary: "Update a document" },
		},
		async (req) => {
			const { documentId } = DocumentParamsSchema.parse(req.params);
			const body = UpdateDocumentSchema.parse(req.body);
			const access = await assertDocumentAccess(
				app.db,
				req.principal!,
				documentId,
				"member",
			);

			const doc = await app.db
				.updateTable("documents")
				.set({
					...body,
					...(body.content !== undefined
						? {
								size_bytes: Buffer.byteLength(body.content, "utf8"),
								status: body.status ?? "pending",
							}
						: {}),
					lastupdated: sql`now()`,
				})
				.where("id", "=", documentId)
				.returningAll()
				.executeTakeFirst();

			if (!doc) throw AppError.notFound("Document");
			await app.cache.del(`doc:${documentId}`);
			await app.semanticCache.invalidateWorkspace(access.workspaceId);

			if (body.content !== undefined && body.content.trim().length > 0) {
				await app.jobs.enqueueIngestion({
					documentId,
					workspaceId: access.workspaceId,
					organizationId: access.organizationId,
					attemptId: crypto.randomUUID(),
				});
			}

			return doc;
		},
	);

	app.delete(
		"/api/v1/documents/:documentId",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Documents"],
				summary: "Delete a document, its chunks, and object storage file",
			},
		},
		async (req, rep) => {
			const { documentId } = DocumentParamsSchema.parse(req.params);
			const access = await assertDocumentAccess(
				app.db,
				req.principal!,
				documentId,
				"member",
			);

			const deleted = await app.db
				.deleteFrom("documents")
				.where("id", "=", documentId)
				.returning(["id", "storage_key"])
				.executeTakeFirst();

			if (!deleted) throw AppError.notFound("Document");

			if (deleted.storage_key) {
				await app.storage.deleteObject(deleted.storage_key).catch(() => {});
			}
			await app.cache.del(`doc:${documentId}`);
			await app.semanticCache.invalidateWorkspace(access.workspaceId);
			return rep.status(204).send();
		},
	);
}
