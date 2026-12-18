import {
	generateApiKey,
	generateOpaqueToken,
	hashPassword,
	MembershipRoleSchema,
	sha256Hex,
	verifyPassword,
} from "@recall/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../error.js";
import {
	assertOrgRole,
	requireAuth,
	signAccessToken,
} from "../services/auth.js";

const SignupSchema = z.object({
	email: z.string().trim().toLowerCase().email(),
	name: z.string().trim().min(1).max(100),
	password: z.string().min(8).max(128),
	organizationName: z.string().trim().min(1).max(100).optional(),
	organizationSlug: z
		.string()
		.trim()
		.toLowerCase()
		.regex(/^[a-z0-9-]{3,40}$/)
		.optional(),
});

const LoginSchema = z.object({
	email: z.string().trim().toLowerCase().email(),
	password: z.string().min(1),
});

const RefreshSchema = z.object({
	refreshToken: z.string().min(10),
});

const OrgParamsSchema = z.object({ orgId: z.string().uuid() });
const KeyParamsSchema = z.object({
	orgId: z.string().uuid(),
	keyId: z.string().uuid(),
});
const CreateApiKeySchema = z.object({
	name: z.string().trim().min(1).max(100),
	role: MembershipRoleSchema.default("member"),
});

export async function authRoutes(app: FastifyInstance) {
	async function issueTokenPair(
		user: { id: string; email: string; name: string },
		familyId: string = crypto.randomUUID(),
	) {
		const accessToken = await signAccessToken(
			app.config.JWT_SECRET,
			{ sub: user.id, email: user.email, name: user.name },
			app.config.JWT_ACCESS_TTL_SECONDS,
		);
		const { token: refreshToken, tokenHash } = generateOpaqueToken();
		const expiresAt = new Date(
			Date.now() + app.config.JWT_REFRESH_TTL_DAYS * 86_400_000,
		);

		await app.db
			.insertInto("refresh_tokens")
			.values({
				user_id: user.id,
				token_hash: tokenHash,
				family_id: familyId,
				expires_at: expiresAt,
			})
			.execute();

		return {
			accessToken,
			refreshToken,
			expiresInSeconds: app.config.JWT_ACCESS_TTL_SECONDS,
		};
	}

	app.post(
		"/api/v1/auth/signup",
		{
			schema: {
				tags: ["Auth"],
				summary: "Create a user account (and optional initial organization)",
			},
		},
		async (req, rep) => {
			const body = SignupSchema.parse(req.body);
			const passwordHash = await hashPassword(body.password);

			const result = await app.db.transaction().execute(async (trx) => {
				const user = await trx
					.insertInto("users")
					.values({
						email: body.email,
						name: body.name,
						password_hash: passwordHash,
					})
					.returning(["id", "email", "name", "created_at"])
					.executeTakeFirstOrThrow();

				let organization = null;
				if (body.organizationName && body.organizationSlug) {
					organization = await trx
						.insertInto("organizations")
						.values({
							name: body.organizationName,
							slug: body.organizationSlug,
						})
						.returningAll()
						.executeTakeFirstOrThrow();

					await trx
						.insertInto("memberships")
						.values({
							organization_id: organization.id,
							user_id: user.id,
							role: "owner",
						})
						.execute();
				}

				return { user, organization };
			});

			const tokens = await issueTokenPair(result.user);
			return rep.status(201).send({
				user: result.user,
				organization: result.organization,
				...tokens,
			});
		},
	);

	app.post(
		"/api/v1/auth/login",
		{ schema: { tags: ["Auth"], summary: "Login with email and password" } },
		async (req) => {
			const body = LoginSchema.parse(req.body);
			const user = await app.db
				.selectFrom("users")
				.selectAll()
				.where("email", "=", body.email)
				.executeTakeFirst();

			if (!user || !(await verifyPassword(body.password, user.password_hash))) {
				throw AppError.unauthorized("Invalid email or password");
			}

			const tokens = await issueTokenPair(user);
			return {
				user: {
					id: user.id,
					email: user.email,
					name: user.name,
					created_at: user.created_at,
				},
				...tokens,
			};
		},
	);

	app.post(
		"/api/v1/auth/refresh",
		{
			schema: {
				tags: ["Auth"],
				summary: "Rotate refresh token (with token-reuse detection)",
			},
		},
		async (req) => {
			const { refreshToken } = RefreshSchema.parse(req.body);
			const hash = sha256Hex(refreshToken);

			const tokenRow = await app.db
				.selectFrom("refresh_tokens")
				.selectAll()
				.where("token_hash", "=", hash)
				.executeTakeFirst();

			if (!tokenRow) {
				throw AppError.unauthorized("Invalid refresh token");
			}

			// Reuse detection: if an already-revoked token is replayed, revoke the entire family!
			if (tokenRow.revoked_at !== null) {
				await app.db
					.updateTable("refresh_tokens")
					.set({ revoked_at: new Date() })
					.where("family_id", "=", tokenRow.family_id)
					.where("revoked_at", "is", null)
					.execute();
				throw AppError.unauthorized(
					"Refresh token reuse detected; session family revoked",
				);
			}

			if (new Date(tokenRow.expires_at).getTime() <= Date.now()) {
				throw AppError.unauthorized("Refresh token expired");
			}

			await app.db
				.updateTable("refresh_tokens")
				.set({ revoked_at: new Date() })
				.where("id", "=", tokenRow.id)
				.execute();

			const user = await app.db
				.selectFrom("users")
				.select(["id", "email", "name"])
				.where("id", "=", tokenRow.user_id)
				.executeTakeFirstOrThrow();

			return issueTokenPair(user, tokenRow.family_id);
		},
	);

	app.post(
		"/api/v1/auth/logout",
		{ schema: { tags: ["Auth"], summary: "Revoke a refresh token" } },
		async (req, rep) => {
			const { refreshToken } = RefreshSchema.parse(req.body);
			await app.db
				.updateTable("refresh_tokens")
				.set({ revoked_at: new Date() })
				.where("token_hash", "=", sha256Hex(refreshToken))
				.execute();
			return rep.status(204).send();
		},
	);

	app.get(
		"/api/v1/auth/me",
		{
			preHandler: requireAuth,
			schema: { tags: ["Auth"], summary: "Inspect current authenticated identity" },
		},
		async (req) => {
			return { principal: req.principal };
		},
	);

	// Programmatic API Keys per Organization
	app.post(
		"/api/v1/organizations/:orgId/api-keys",
		{
			preHandler: requireAuth,
			schema: {
				tags: ["API Keys"],
				summary: "Create a scoped organization API key (shown once)",
			},
		},
		async (req, rep) => {
			const { orgId } = OrgParamsSchema.parse(req.params);
			const body = CreateApiKeySchema.parse(req.body);
			await assertOrgRole(app.db, req.principal!, orgId, "admin");

			const generated = generateApiKey();
			const row = await app.db
				.insertInto("api_keys")
				.values({
					organization_id: orgId,
					created_by_user_id: req.principal!.userId,
					name: body.name,
					key_prefix: generated.prefix,
					key_hash: generated.keyHash,
					role: body.role,
				})
				.returning([
					"id",
					"organization_id",
					"name",
					"key_prefix",
					"role",
					"created_at",
				])
				.executeTakeFirstOrThrow();

			return rep.status(201).send({
				...row,
				apiKey: generated.plaintext,
			});
		},
	);

	app.get(
		"/api/v1/organizations/:orgId/api-keys",
		{
			preHandler: requireAuth,
			schema: { tags: ["API Keys"], summary: "List organization API keys" },
		},
		async (req) => {
			const { orgId } = OrgParamsSchema.parse(req.params);
			await assertOrgRole(app.db, req.principal!, orgId, "admin");

			const items = await app.dbRead
				.selectFrom("api_keys")
				.select([
					"id",
					"organization_id",
					"name",
					"key_prefix",
					"role",
					"last_used_at",
					"revoked_at",
					"created_at",
				])
				.where("organization_id", "=", orgId)
				.orderBy("created_at", "desc")
				.execute();

			return { items };
		},
	);

	app.delete(
		"/api/v1/organizations/:orgId/api-keys/:keyId",
		{
			preHandler: requireAuth,
			schema: { tags: ["API Keys"], summary: "Revoke an organization API key" },
		},
		async (req, rep) => {
			const { orgId, keyId } = KeyParamsSchema.parse(req.params);
			await assertOrgRole(app.db, req.principal!, orgId, "admin");

			const updated = await app.db
				.updateTable("api_keys")
				.set({ revoked_at: new Date() })
				.where("id", "=", keyId)
				.where("organization_id", "=", orgId)
				.returning("id")
				.executeTakeFirst();

			if (!updated) throw AppError.notFound("API key");
			return rep.status(204).send();
		},
	);
}
