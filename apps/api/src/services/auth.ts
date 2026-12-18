import type { DB, MembershipRole } from "@recall/db";
import { sha256Hex } from "@recall/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { jwtVerify, SignJWT } from "jose";
import type { Kysely } from "kysely";
import { AppError } from "../error.js";

export interface AuthPrincipal {
	kind: "jwt" | "api_key";
	userId: string | null;
	userName: string;
	email?: string;
	apiKeyId?: string;
	apiKeyOrgId?: string;
	apiKeyRole?: MembershipRole;
}

const ROLE_WEIGHT: Record<MembershipRole, number> = {
	member: 1,
	admin: 2,
	owner: 3,
};

export function hasMinimumRole(
	actual: MembershipRole,
	required: MembershipRole,
): boolean {
	return ROLE_WEIGHT[actual] >= ROLE_WEIGHT[required];
}

export async function signAccessToken(
	secret: string,
	payload: { sub: string; email: string; name: string },
	ttlSeconds: number,
): Promise<string> {
	const key = new TextEncoder().encode(secret);
	return new SignJWT({ email: payload.email, name: payload.name })
		.setProtectedHeader({ alg: "HS256" })
		.setSubject(payload.sub)
		.setIssuedAt()
		.setExpirationTime(`${ttlSeconds}s`)
		.sign(key);
}

export async function verifyAccessToken(
	secret: string,
	token: string,
): Promise<{ userId: string; email: string; name: string }> {
	try {
		const key = new TextEncoder().encode(secret);
		const { payload } = await jwtVerify(token, key);
		if (!payload.sub) throw new Error("Missing sub");
		return {
			userId: payload.sub,
			email: String(payload.email ?? ""),
			name: String(payload.name ?? ""),
		};
	} catch {
		throw AppError.unauthorized("Invalid or expired access token");
	}
}

export async function resolvePrincipal(
	app: FastifyInstance,
	authHeader?: string,
	apiKeyHeader?: string,
): Promise<AuthPrincipal> {
	if (apiKeyHeader) {
		const hash = sha256Hex(apiKeyHeader.trim());
		const keyRow = await app.db
			.selectFrom("api_keys")
			.selectAll()
			.where("key_hash", "=", hash)
			.where("revoked_at", "is", null)
			.executeTakeFirst();

		if (!keyRow) {
			throw AppError.unauthorized("Invalid or revoked API key");
		}

		// Best-effort last_used_at update (non-blocking)
		void app.db
			.updateTable("api_keys")
			.set({ last_used_at: new Date() })
			.where("id", "=", keyRow.id)
			.execute()
			.catch(() => {});

		return {
			kind: "api_key",
			userId: keyRow.created_by_user_id,
			userName: `api-key:${keyRow.name}`,
			apiKeyId: keyRow.id,
			apiKeyOrgId: keyRow.organization_id,
			apiKeyRole: keyRow.role,
		};
	}

	if (authHeader?.startsWith("Bearer ")) {
		const token = authHeader.slice("Bearer ".length).trim();
		const claims = await verifyAccessToken(app.config.JWT_SECRET, token);
		return {
			kind: "jwt",
			userId: claims.userId,
			userName: claims.name,
			email: claims.email,
		};
	}

	throw AppError.unauthorized(
		"Provide Authorization: Bearer <token> or X-API-Key header",
	);
}

export async function requireAuth(
	this: FastifyInstance,
	req: FastifyRequest,
	rep: FastifyReply,
): Promise<void> {
	const authHeader = req.headers.authorization;
	const apiKeyHeader = req.headers["x-api-key"] as string | undefined;

	const principal = await resolvePrincipal(this, authHeader, apiKeyHeader);
	req.principal = principal;

	// Enforce per-principal / per-API-key token-bucket rate limit
	const bucketKey =
		principal.kind === "api_key"
			? `apikey:${principal.apiKeyId}`
			: `user:${principal.userId}`;
	const rl = await this.rateLimiter.consume(
		bucketKey,
		this.config.RATE_LIMIT_CAPACITY,
		this.config.RATE_LIMIT_REFILL_PER_SEC,
	);

	rep.header("x-ratelimit-limit", String(rl.limit));
	rep.header("x-ratelimit-remaining", String(rl.remaining));

	if (!rl.allowed) {
		this.metrics.rateLimitRejectedTotal.inc({ scope: principal.kind });
		rep.header("retry-after", String(rl.retryAfterSeconds));
		throw AppError.tooManyRequests("Rate limit exceeded", {
			retryAfterSeconds: rl.retryAfterSeconds,
		});
	}
}

export async function assertOrgRole(
	db: Kysely<DB>,
	principal: AuthPrincipal,
	organizationId: string,
	minRole: MembershipRole = "member",
): Promise<{ organizationId: string; role: MembershipRole }> {
	if (principal.kind === "api_key") {
		if (principal.apiKeyOrgId !== organizationId) {
			throw AppError.forbidden("API key does not belong to this organization");
		}
		const role = principal.apiKeyRole ?? "member";
		if (!hasMinimumRole(role, minRole)) {
			throw AppError.forbidden(`Requires ${minRole} role`);
		}
		return { organizationId, role };
	}

	if (!principal.userId) {
		throw AppError.unauthorized();
	}

	const membership = await db
		.selectFrom("memberships")
		.select(["organization_id", "role"])
		.where("organization_id", "=", organizationId)
		.where("user_id", "=", principal.userId)
		.executeTakeFirst();

	if (!membership) {
		throw AppError.forbidden("You do not have access to this organization");
	}

	if (!hasMinimumRole(membership.role, minRole)) {
		throw AppError.forbidden(`Requires ${minRole} role`);
	}

	return { organizationId, role: membership.role };
}

export async function assertWorkspaceAccess(
	db: Kysely<DB>,
	principal: AuthPrincipal,
	workspaceId: string,
	minRole: MembershipRole = "member",
): Promise<{ workspaceId: string; organizationId: string; role: MembershipRole }> {
	const ws = await db
		.selectFrom("workspaces")
		.select(["id", "organization_id"])
		.where("id", "=", workspaceId)
		.executeTakeFirst();

	if (!ws) {
		throw AppError.notFound("Workspace");
	}

	const { role } = await assertOrgRole(
		db,
		principal,
		ws.organization_id,
		minRole,
	);
	return {
		workspaceId: ws.id,
		organizationId: ws.organization_id,
		role,
	};
}

export async function assertDocumentAccess(
	db: Kysely<DB>,
	principal: AuthPrincipal,
	documentId: string,
	minRole: MembershipRole = "member",
): Promise<{
	documentId: string;
	workspaceId: string;
	organizationId: string;
	role: MembershipRole;
}> {
	const row = await db
		.selectFrom("documents")
		.innerJoin("workspaces", "workspaces.id", "documents.workspace_id")
		.select([
			"documents.id as documentId",
			"documents.workspace_id as workspaceId",
			"workspaces.organization_id as organizationId",
		])
		.where("documents.id", "=", documentId)
		.executeTakeFirst();

	if (!row) {
		throw AppError.notFound("Document");
	}

	const { role } = await assertOrgRole(
		db,
		principal,
		row.organizationId,
		minRole,
	);
	return { ...row, role };
}
