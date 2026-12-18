import { MembershipRoleSchema } from "@recall/shared";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { z } from "zod";
import { AppError } from "../error.js";
import { assertOrgRole, requireAuth } from "../services/auth.js";

const CreateOrgSchema = z.object({
	name: z.string().trim().min(1).max(100),
	slug: z
		.string()
		.trim()
		.toLowerCase()
		.regex(/^[a-z0-9-]+$/)
		.min(3)
		.max(50),
	dailyTokenQuota: z.number().int().positive().max(10_000_000).optional(),
});

const OrgParamsSchema = z.object({
	orgId: z.string().uuid(),
});

const AddMemberSchema = z.object({
	email: z.string().trim().toLowerCase().email(),
	role: MembershipRoleSchema.default("member"),
});

export async function organizationRoutes(app: FastifyInstance) {
	app.post(
		"/api/v1/organizations",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Organizations"],
				summary: "Create an organization (caller becomes owner)",
			},
		},
		async (req, rep) => {
			if (!req.principal?.userId) {
				throw AppError.forbidden("User token required to create organizations");
			}
			const body = CreateOrgSchema.parse(req.body);

			const org = await app.db.transaction().execute(async (trx) => {
				const created = await trx
					.insertInto("organizations")
					.values({
						name: body.name,
						slug: body.slug,
						...(body.dailyTokenQuota !== undefined
							? { daily_token_quota: body.dailyTokenQuota }
							: {}),
					})
					.returningAll()
					.executeTakeFirstOrThrow();

				await trx
					.insertInto("memberships")
					.values({
						organization_id: created.id,
						user_id: req.principal!.userId!,
						role: "owner",
					})
					.execute();

				return created;
			});

			return rep.status(201).send(org);
		},
	);

	app.get(
		"/api/v1/organizations",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Organizations"],
				summary: "List organizations the caller belongs to",
			},
		},
		async (req) => {
			if (req.principal?.kind === "api_key" && req.principal.apiKeyOrgId) {
				const org = await app.dbRead
					.selectFrom("organizations")
					.selectAll()
					.where("id", "=", req.principal.apiKeyOrgId)
					.executeTakeFirst();
				return { items: org ? [org] : [] };
			}

			const items = await app.dbRead
				.selectFrom("organizations")
				.innerJoin(
					"memberships",
					"memberships.organization_id",
					"organizations.id",
				)
				.select([
					"organizations.id",
					"organizations.name",
					"organizations.slug",
					"organizations.daily_token_quota",
					"organizations.created_at",
					"memberships.role",
				])
				.where("memberships.user_id", "=", req.principal!.userId!)
				.orderBy("organizations.created_at", "asc")
				.execute();

			return { items };
		},
	);

	app.get(
		"/api/v1/organizations/:orgId",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Organizations"],
				summary: "Get organization details (cache-aside)",
			},
		},
		async (req) => {
			const { orgId } = OrgParamsSchema.parse(req.params);
			await assertOrgRole(app.db, req.principal!, orgId, "member");

			const cacheKey = `org:${orgId}`;
			const cached = await app.cache.get<Record<string, unknown>>(cacheKey);
			if (cached) {
				app.metrics.cacheHitsTotal.inc({ namespace: "organization" });
				return cached;
			}

			app.metrics.cacheMissesTotal.inc({ namespace: "organization" });
			const org = await app.dbRead
				.selectFrom("organizations")
				.selectAll()
				.where("id", "=", orgId)
				.executeTakeFirst();

			if (!org) throw AppError.notFound("Organization");
			await app.cache.set(cacheKey, org, 60);
			return org;
		},
	);

	app.post(
		"/api/v1/organizations/:orgId/members",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Organizations"],
				summary: "Add an existing user to an organization (admin/owner)",
			},
		},
		async (req, rep) => {
			const { orgId } = OrgParamsSchema.parse(req.params);
			const body = AddMemberSchema.parse(req.body);
			await assertOrgRole(app.db, req.principal!, orgId, "admin");

			const user = await app.db
				.selectFrom("users")
				.select(["id", "email", "name"])
				.where("email", "=", body.email)
				.executeTakeFirst();

			if (!user) throw AppError.notFound("User");

			const membership = await app.db
				.insertInto("memberships")
				.values({
					organization_id: orgId,
					user_id: user.id,
					role: body.role,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			return rep.status(201).send({ ...membership, user });
		},
	);

	app.get(
		"/api/v1/organizations/:orgId/usage",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Organizations"],
				summary: "Get 24h and total LLM token & cost usage (read replica)",
			},
		},
		async (req) => {
			const { orgId } = OrgParamsSchema.parse(req.params);
			await assertOrgRole(app.db, req.principal!, orgId, "member");

			const org = await app.dbRead
				.selectFrom("organizations")
				.select(["id", "daily_token_quota"])
				.where("id", "=", orgId)
				.executeTakeFirstOrThrow();

			const daily = await app.dbRead
				.selectFrom("usage_events")
				.select([
					sql<number>`coalesce(sum(prompt_tokens + completion_tokens), 0)::int`.as(
						"tokens",
					),
					sql<number>`coalesce(sum(cost_usd), 0)::float8`.as("costUsd"),
					sql<number>`count(*)::int`.as("requests"),
				])
				.where("organization_id", "=", orgId)
				.where("created_at", ">=", sql<Date>`now() - interval '24 hours'`)
				.executeTakeFirstOrThrow();

			return {
				organizationId: org.id,
				dailyTokenQuota: org.daily_token_quota,
				last24Hours: daily,
			};
		},
	);
}
