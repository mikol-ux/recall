import { EventEmitter } from "node:events";
import type { RealtimeEvent } from "@recall/shared";
import { Redis } from "ioredis";

export interface PresenceMember {
	connectionId: string;
	userId: string;
	userName: string;
	joinedAt: string;
}

type EventListener = (event: RealtimeEvent) => void;

/**
 * Multi-instance real-time fan-out bus.
 * Uses Redis Pub/Sub when REDIS_URL is set (so users connected to API instance A
 * receive events emitted by API instance B or Worker), and EventEmitter locally.
 */
export class RealtimeBus {
	private readonly emitter = new EventEmitter();
	private readonly presence = new Map<string, Map<string, PresenceMember>>();
	private readonly pub?: Redis;
	private readonly sub?: Redis;
	private readonly channel = "recall:realtime";

	constructor(redisUrl?: string) {
		this.emitter.setMaxListeners(500);

		if (redisUrl) {
			this.pub = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
			this.sub = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
			void this.sub.subscribe(this.channel);
			this.sub.on("message", (_ch, raw) => {
				try {
					const event = JSON.parse(raw) as RealtimeEvent;
					this.dispatchLocal(event);
				} catch {
					// ignore malformed pub/sub message
				}
			});
		}
	}

	async publish(event: RealtimeEvent): Promise<void> {
		if (this.pub) {
			await this.pub.publish(this.channel, JSON.stringify(event));
		} else {
			this.dispatchLocal(event);
		}
	}

	private dispatchLocal(event: RealtimeEvent) {
		this.emitter.emit(`org:${event.organizationId}`, event);
		if (event.workspaceId) {
			this.emitter.emit(`ws:${event.workspaceId}`, event);
		}
	}

	subscribeWorkspace(workspaceId: string, listener: EventListener): () => void {
		const key = `ws:${workspaceId}`;
		this.emitter.on(key, listener);
		return () => {
			this.emitter.off(key, listener);
		};
	}

	joinPresence(workspaceId: string, member: PresenceMember): PresenceMember[] {
		let room = this.presence.get(workspaceId);
		if (!room) {
			room = new Map();
			this.presence.set(workspaceId, room);
		}
		room.set(member.connectionId, member);
		return [...room.values()];
	}

	leavePresence(workspaceId: string, connectionId: string): PresenceMember[] {
		const room = this.presence.get(workspaceId);
		if (!room) return [];
		room.delete(connectionId);
		if (room.size === 0) {
			this.presence.delete(workspaceId);
			return [];
		}
		return [...room.values()];
	}

	getPresence(workspaceId: string): PresenceMember[] {
		return [...(this.presence.get(workspaceId)?.values() ?? [])];
	}

	async close(): Promise<void> {
		this.emitter.removeAllListeners();
		this.presence.clear();
		if (this.sub) await this.sub.quit();
		if (this.pub) await this.pub.quit();
	}
}
