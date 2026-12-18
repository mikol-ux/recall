import { cosineSimilarity } from "@recall/ai";
import {
	MemoryTokenBucketLimiter,
	type RateLimiter,
	type RateLimitResult,
	TOKEN_BUCKET_LUA,
} from "@recall/shared";
import { Redis } from "ioredis";

export interface CacheService {
	get<T>(key: string): Promise<T | null>;
	set<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
	del(key: string): Promise<void>;
	delByPrefix(prefix: string): Promise<void>;
	close(): Promise<void>;
}

export class MemoryCacheService implements CacheService {
	private readonly store = new Map<string, { value: string; expiresAt: number }>();

	async get<T>(key: string): Promise<T | null> {
		const entry = this.store.get(key);
		if (!entry) return null;
		if (Date.now() > entry.expiresAt) {
			this.store.delete(key);
			return null;
		}
		return JSON.parse(entry.value) as T;
	}

	async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
		this.store.set(key, {
			value: JSON.stringify(value),
			expiresAt: Date.now() + ttlSeconds * 1000,
		});
	}

	async del(key: string): Promise<void> {
		this.store.delete(key);
	}

	async delByPrefix(prefix: string): Promise<void> {
		for (const k of this.store.keys()) {
			if (k.startsWith(prefix)) this.store.delete(k);
		}
	}

	async close(): Promise<void> {
		this.store.clear();
	}
}

export class RedisCacheService implements CacheService {
	constructor(private readonly redis: Redis) {}

	async get<T>(key: string): Promise<T | null> {
		const raw = await this.redis.get(key);
		return raw ? (JSON.parse(raw) as T) : null;
	}

	async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
		await this.redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
	}

	async del(key: string): Promise<void> {
		await this.redis.del(key);
	}

	async delByPrefix(prefix: string): Promise<void> {
		let cursor = "0";
		do {
			const [next, keys] = await this.redis.scan(
				cursor,
				"MATCH",
				`${prefix}*`,
				"COUNT",
				100,
			);
			cursor = next;
			if (keys.length > 0) await this.redis.del(...keys);
		} while (cursor !== "0");
	}

	async close(): Promise<void> {
		await this.redis.quit();
	}
}

export class RedisTokenBucketLimiter implements RateLimiter {
	constructor(private readonly redis: Redis) {}

	async consume(
		key: string,
		capacity: number,
		refillPerSecond: number,
		cost = 1,
	): Promise<RateLimitResult> {
		const res = (await this.redis.eval(
			TOKEN_BUCKET_LUA,
			1,
			`ratelimit:${key}`,
			String(capacity),
			String(refillPerSecond),
			String(Date.now()),
			String(cost),
		)) as [number, number, number];

		return {
			allowed: res[0] === 1,
			remaining: res[1] ?? 0,
			limit: capacity,
			retryAfterSeconds: res[2] ?? 0,
		};
	}
}

export interface SemanticCacheEntry {
	question: string;
	embedding: number[];
	answer: string;
	citations: unknown[];
	model: string;
}

/**
 * Semantic cache for repeated or closely paraphrased RAG questions per workspace.
 * Invalidated automatically whenever documents in that workspace are modified.
 */
export class SemanticCache {
	constructor(
		private readonly cache: CacheService,
		private readonly threshold = 0.94,
		private readonly maxEntriesPerWorkspace = 25,
		private readonly ttlSeconds = 300,
	) {}

	private key(workspaceId: string) {
		return `semcache:${workspaceId}`;
	}

	async lookup(
		workspaceId: string,
		queryEmbedding: number[],
	): Promise<SemanticCacheEntry | null> {
		const entries =
			(await this.cache.get<SemanticCacheEntry[]>(this.key(workspaceId))) ?? [];
		let best: SemanticCacheEntry | null = null;
		let bestScore = this.threshold;

		for (const entry of entries) {
			const score = cosineSimilarity(queryEmbedding, entry.embedding);
			if (score >= bestScore) {
				bestScore = score;
				best = entry;
			}
		}
		return best;
	}

	async store(workspaceId: string, entry: SemanticCacheEntry): Promise<void> {
		const entries =
			(await this.cache.get<SemanticCacheEntry[]>(this.key(workspaceId))) ?? [];
		const next = [entry, ...entries].slice(0, this.maxEntriesPerWorkspace);
		await this.cache.set(this.key(workspaceId), next, this.ttlSeconds);
	}

	async invalidateWorkspace(workspaceId: string): Promise<void> {
		await this.cache.del(this.key(workspaceId));
	}
}

export function createCacheAndLimiter(redisUrl?: string): {
	cache: CacheService;
	rateLimiter: RateLimiter;
	semanticCache: SemanticCache;
	redis?: Redis;
} {
	if (redisUrl) {
		const redis = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
		const cache = new RedisCacheService(redis);
		return {
			cache,
			rateLimiter: new RedisTokenBucketLimiter(redis),
			semanticCache: new SemanticCache(cache),
			redis,
		};
	}

	const cache = new MemoryCacheService();
	return {
		cache,
		rateLimiter: new MemoryTokenBucketLimiter(),
		semanticCache: new SemanticCache(cache),
	};
}
