import { withTenantContext } from "@recall/db";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../error.js";
import {
	assertOrgRole,
	assertWorkspaceAccess,
	requireAuth,
} from "../services/auth.js";

const OrgParamsSchema = z.object({
	orgId: z.string().uuid(),
});

const WorkspaceParamsSchema = z.object({
	workspaceId: z.string().uuid(),
});

const CreateWorkspaceSchema = z.object({
	name: z.string().trim().min(1).max(100),
});

const UpdateWorkspaceSchema = z.object({
	name: z.string().trim().min(1).max(100),
});

export async function workspaceRoutes(app: FastifyInstance) {
	app.post(
		"/api/v1/organizations/:orgId/workspaces",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Workspaces"],
				summary: "Create a workspace inside an organization",
			},
		},
		async (req, rep) => {
			const { orgId } = OrgParamsSchema.parse(req.params);
			const body = CreateWorkspaceSchema.parse(req.body);
			await assertOrgRole(app.db, req.principal!, orgId, "member");

			const workspace = await withTenantContext(app.db, orgId, async (trx) => {
				return trx
					.insertInto("workspaces")
					.values({ organization_id: orgId, name: body.name })
					.returningAll()
					.executeTakeFirstOrThrow();
			});

			await app.cache.del(`workspaces:org:${orgId}`);
			return rep.status(201).send(workspace);
		},
	);

	app.get(
		"/api/v1/organizations/:orgId/workspaces",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Workspaces"],
				summary: "List all workspaces for an organization (cached)",
			},
		},
		async (req) => {
			const { orgId } = OrgParamsSchema.parse(req.params);
			await assertOrgRole(app.db, req.principal!, orgId, "member");

			const cacheKey = `workspaces:org:${orgId}`;
			const cached = await app.cache.get<{ items: unknown[] }>(cacheKey);
			if (cached) {
				app.metrics.cacheHitsTotal.inc({ namespace: "workspaces" });
				return cached;
			}

			app.metrics.cacheMissesTotal.inc({ namespace: "workspaces" });
			const items = await app.dbRead
				.selectFrom("workspaces")
				.selectAll()
				.where("organization_id", "=", orgId)
				.orderBy("created_at", "asc")
				.execute();

			const payload = { items };
			await app.cache.set(cacheKey, payload, 60);
			return payload;
		},
	);

	app.patch(
		"/api/v1/workspaces/:workspaceId",
		{
			preHandler: requireAuth,
			schema: { tags: ["Workspaces"], summary: "Rename a workspace" },
		},
		async (req) => {
			const { workspaceId } = WorkspaceParamsSchema.parse(req.params);
			const body = UpdateWorkspaceSchema.parse(req.body);
			const access = await assertWorkspaceAccess(
				app.db,
				req.principal!,
				workspaceId,
				"admin",
			);

			const workspace = await app.db
				.updateTable("workspaces")
				.set({ name: body.name })
				.where("id", "=", workspaceId)
				.returningAll()
				.executeTakeFirst();

			if (!workspace) throw AppError.notFound("Workspace");
			await app.cache.del(`workspaces:org:${access.organizationId}`);
			return workspace;
		},
	);

	app.delete(
		"/api/v1/workspaces/:workspaceId",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Workspaces"],
				summary: "Delete a workspace and cascade its documents",
			},
		},
		async (req, rep) => {
			const { workspaceId } = WorkspaceParamsSchema.parse(req.params);
			const access = await assertWorkspaceAccess(
				app.db,
				req.principal!,
				workspaceId,
				"admin",
			);

			const result = await app.db
				.deleteFrom("workspaces")
				.where("id", "=", workspaceId)
				.executeTakeFirst();

			if (result.numDeletedRows === 0n) {
				throw AppError.notFound("Workspace");
			}

			await app.cache.del(`workspaces:org:${access.organizationId}`);
			await app.semanticCache.invalidateWorkspace(workspaceId);
			return rep.status(204).send();
		},
	);
}
