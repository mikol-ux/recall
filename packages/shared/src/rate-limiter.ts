export interface RateLimitResult {
	allowed: boolean;
	remaining: number;
	limit: number;
	retryAfterSeconds: number;
}

export interface RateLimiter {
	consume(
		key: string,
		capacity: number,
		refillPerSecond: number,
		cost?: number,
	): Promise<RateLimitResult>;
}

/**
 * Atomic Redis Lua token-bucket script.
 * Runs inside Redis in a single round-trip with no race conditions across API instances.
 */
export const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_rate = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])

local data = redis.call("HMGET", key, "tokens", "ts")
local tokens = tonumber(data[1])
local last_ts = tonumber(data[2])

if tokens == nil then
  tokens = capacity
  last_ts = now_ms
else
  local elapsed = math.max(0, (now_ms - last_ts) / 1000.0)
  tokens = math.min(capacity, tokens + elapsed * refill_rate)
  last_ts = now_ms
end

local allowed = 0
local retry_after = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry_after = math.ceil((cost - tokens) / refill_rate)
end

local ttl = math.ceil((capacity / refill_rate) * 2)
redis.call("HMSET", key, "tokens", tokens, "ts", last_ts)
redis.call("EXPIRE", key, math.max(ttl, 60))

return { allowed, math.floor(tokens), retry_after }
`;

interface BucketState {
	tokens: number;
	lastTs: number;
}

/**
 * In-memory token-bucket rate limiter used when Redis is not configured
 * (local standalone dev and unit/integration tests).
 */
export class MemoryTokenBucketLimiter implements RateLimiter {
	private readonly buckets = new Map<string, BucketState>();

	async consume(
		key: string,
		capacity: number,
		refillPerSecond: number,
		cost = 1,
		nowMs = Date.now(),
	): Promise<RateLimitResult> {
		const existing = this.buckets.get(key);
		let tokens = capacity;

		if (existing) {
			const elapsedSec = Math.max(0, (nowMs - existing.lastTs) / 1000);
			tokens = Math.min(capacity, existing.tokens + elapsedSec * refillPerSecond);
		}

		if (tokens >= cost) {
			tokens -= cost;
			this.buckets.set(key, { tokens, lastTs: nowMs });
			return {
				allowed: true,
				remaining: Math.floor(tokens),
				limit: capacity,
				retryAfterSeconds: 0,
			};
		}

		this.buckets.set(key, { tokens, lastTs: nowMs });
		const retryAfterSeconds = Math.ceil((cost - tokens) / refillPerSecond);
		return {
			allowed: false,
			remaining: Math.floor(tokens),
			limit: capacity,
			retryAfterSeconds,
		};
	}

	clear() {
		this.buckets.clear();
	}
}
