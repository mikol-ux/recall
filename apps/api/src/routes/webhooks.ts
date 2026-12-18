import { randomBytes } from "node:crypto";
import { WebhookEventTypeSchema } from "@recall/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../error.js";
import { assertOrgRole, requireAuth } from "../services/auth.js";

const OrgParamsSchema = z.object({ orgId: z.string().uuid() });
const WebhookParamsSchema = z.object({
	orgId: z.string().uuid(),
	webhookId: z.string().uuid(),
});

const CreateWebhookSchema = z.object({
	url: z.string().url(),
	events: z.array(WebhookEventTypeSchema).min(1),
});

export async function webhookRoutes(app: FastifyInstance) {
	app.post(
		"/api/v1/organizations/:orgId/webhooks",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Webhooks"],
				summary: "Register a signed webhook endpoint for an organization",
			},
		},
		async (req, rep) => {
			const { orgId } = OrgParamsSchema.parse(req.params);
			const body = CreateWebhookSchema.parse(req.body);
			await assertOrgRole(app.db, req.principal!, orgId, "admin");

			const secret = `whsec_${randomBytes(24).toString("hex")}`;
			const hook = await app.db
				.insertInto("webhooks")
				.values({
					organization_id: orgId,
					url: body.url,
					secret,
					events: body.events,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			return rep.status(201).send(hook);
		},
	);

	app.get(
		"/api/v1/organizations/:orgId/webhooks",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Webhooks"],
				summary: "List organization webhooks (secrets masked)",
			},
		},
		async (req) => {
			const { orgId } = OrgParamsSchema.parse(req.params);
			await assertOrgRole(app.db, req.principal!, orgId, "admin");

			const items = await app.dbRead
				.selectFrom("webhooks")
				.select([
					"id",
					"organization_id",
					"url",
					"events",
					"active",
					"created_at",
				])
				.where("organization_id", "=", orgId)
				.orderBy("created_at", "desc")
				.execute();

			return { items };
		},
	);

	app.delete(
		"/api/v1/organizations/:orgId/webhooks/:webhookId",
		{
			preHandler: requireAuth,
			schema: { tags: ["Webhooks"], summary: "Delete a webhook" },
		},
		async (req, rep) => {
			const { orgId, webhookId } = WebhookParamsSchema.parse(req.params);
			await assertOrgRole(app.db, req.principal!, orgId, "admin");

			const res = await app.db
				.deleteFrom("webhooks")
				.where("id", "=", webhookId)
				.where("organization_id", "=", orgId)
				.executeTakeFirst();

			if (res.numDeletedRows === 0n) throw AppError.notFound("Webhook");
			return rep.status(204).send();
		},
	);

	app.get(
		"/api/v1/organizations/:orgId/webhooks/:webhookId/deliveries",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["Webhooks"],
				summary: "Inspect delivery attempts and responses for a webhook",
			},
		},
		async (req) => {
			const { orgId, webhookId } = WebhookParamsSchema.parse(req.params);
			await assertOrgRole(app.db, req.principal!, orgId, "admin");

			const items = await app.dbRead
				.selectFrom("webhook_deliveries")
				.selectAll()
				.where("webhook_id", "=", webhookId)
				.where("organization_id", "=", orgId)
				.orderBy("created_at", "desc")
				.limit(50)
				.execute();

			return { items };
		},
	);
}
