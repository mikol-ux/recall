import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { assertWorkspaceAccess, resolvePrincipal } from "../services/auth.js";

const WsParamsSchema = z.object({ workspaceId: z.string().uuid() });
const WsQuerySchema = z.object({
	token: z.string().optional(),
	apiKey: z.string().optional(),
});

export async function realtimeRoutes(app: FastifyInstance) {
	app.get(
		"/api/v1/workspaces/:workspaceId/ws",
		{
			websocket: true,
			schema: {
				tags: ["Real-time"],
				summary:
					"WebSocket stream for live document status, presence, and chat events",
			},
		},
		async (socket, req) => {
			let workspaceId: string;
			let organizationId: string;
			let userId: string;
			let userName: string;

			try {
				const params = WsParamsSchema.parse(req.params);
				const query = WsQuerySchema.parse(req.query);
				const authHeader =
					req.headers.authorization ??
					(query.token ? `Bearer ${query.token}` : undefined);
				const apiKeyHeader =
					(req.headers["x-api-key"] as string | undefined) ?? query.apiKey;

				const principal = await resolvePrincipal(app, authHeader, apiKeyHeader);
				const access = await assertWorkspaceAccess(
					app.db,
					principal,
					params.workspaceId,
					"member",
				);
				workspaceId = access.workspaceId;
				organizationId = access.organizationId;
				userId = principal.userId ?? principal.apiKeyId ?? "anonymous";
				userName = principal.userName;
			} catch (err) {
				socket.close(
					4401,
					err instanceof Error ? err.message : "Unauthorized",
				);
				return;
			}

			const connectionId = crypto.randomUUID();
			app.metrics.activeWsConnections.inc();

			const members = app.realtime.joinPresence(workspaceId, {
				connectionId,
				userId,
				userName,
				joinedAt: new Date().toISOString(),
			});

			// Send current presence snapshot immediately to the new client
			socket.send(
				JSON.stringify({
					type: "presence.state",
					organizationId,
					workspaceId,
					payload: { members },
					timestamp: new Date().toISOString(),
				}),
			);

			await app.realtime.publish({
				type: "presence.joined",
				organizationId,
				workspaceId,
				payload: { connectionId, userId, userName },
				timestamp: new Date().toISOString(),
			});

			const unsubscribe = app.realtime.subscribeWorkspace(
				workspaceId,
				(event) => {
					if (socket.readyState === socket.OPEN) {
						socket.send(JSON.stringify(event));
					}
				},
			);

			// Heartbeat keep-alive (detects dead connections across load balancers)
			const heartbeat = setInterval(() => {
				if (socket.readyState === socket.OPEN) {
					socket.ping();
				}
			}, 30_000).unref();

			socket.on("message", (raw: Buffer | string) => {
				try {
					const msg = JSON.parse(String(raw)) as { type?: string };
					if (msg.type === "ping" && socket.readyState === socket.OPEN) {
						socket.send(
							JSON.stringify({
								type: "pong",
								timestamp: new Date().toISOString(),
							}),
						);
					}
				} catch {
					// ignore non-JSON frames
				}
			});

			socket.on("close", () => {
				clearInterval(heartbeat);
				unsubscribe();
				app.metrics.activeWsConnections.dec();
				app.realtime.leavePresence(workspaceId, connectionId);
				void app.realtime.publish({
					type: "presence.left",
					organizationId,
					workspaceId,
					payload: { connectionId, userId, userName },
					timestamp: new Date().toISOString(),
				});
			});
		},
	);
}
