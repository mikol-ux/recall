import { describe, expect, it } from "vitest";
import {
	CircuitBreaker,
	generateApiKey,
	hashPassword,
	MemoryTokenBucketLimiter,
	signWebhookPayload,
	verifyPassword,
	verifyWebhookSignature,
} from "../src/index.js";

describe("crypto helpers", () => {
	it("hashes and verifies passwords with scrypt", async () => {
		const hash = await hashPassword("super-secret-password");
		expect(hash).toMatch(/^scrypt\$/);
		expect(await verifyPassword("super-secret-password", hash)).toBe(true);
		expect(await verifyPassword("wrong-password", hash)).toBe(false);
	});

	it("generates prefixed API keys with SHA-256 hash", () => {
		const key = generateApiKey();
		expect(key.plaintext.startsWith("rc_live_")).toBe(true);
		expect(key.prefix).toBe(key.plaintext.slice(0, 14));
		expect(key.keyHash).toHaveLength(64);
	});

	it("signs and verifies HMAC webhook payloads and rejects tampering or replay", () => {
		const secret = "whsec_test_secret";
		const payload = JSON.stringify({ event: "document.processed" });
		const ts = 1_700_000_000;
		const sig = signWebhookPayload(secret, ts, payload);

		expect(verifyWebhookSignature(secret, payload, sig, 300, ts + 10)).toBe(
			true,
		);
		expect(
			verifyWebhookSignature(secret, `${payload}!`, sig, 300, ts + 10),
		).toBe(false);
		expect(verifyWebhookSignature(secret, payload, sig, 300, ts + 500)).toBe(
			false,
		);
	});
});

describe("MemoryTokenBucketLimiter", () => {
	it("enforces burst capacity and refills over time", async () => {
		const limiter = new MemoryTokenBucketLimiter();
		const r1 = await limiter.consume("tenant:1", 2, 1, 1, 1000);
		const r2 = await limiter.consume("tenant:1", 2, 1, 1, 1000);
		const r3 = await limiter.consume("tenant:1", 2, 1, 1, 1000);

		expect(r1.allowed).toBe(true);
		expect(r2.allowed).toBe(true);
		expect(r3.allowed).toBe(false);
		expect(r3.retryAfterSeconds).toBeGreaterThanOrEqual(1);

		// After 1.5s at 1 token/sec, 1 token has refilled
		const r4 = await limiter.consume("tenant:1", 2, 1, 1, 2500);
		expect(r4.allowed).toBe(true);
	});
});

describe("CircuitBreaker", () => {
	it("opens after threshold failures and closes after successful half-open probe", async () => {
		const cb = new CircuitBreaker({
			name: "test-llm",
			failureThreshold: 2,
			resetTimeoutMs: 5000,
		});

		await expect(
			cb.execute(async () => {
				throw new Error("timeout");
			}, 1000),
		).rejects.toThrow("timeout");
		expect(cb.getState(1000)).toBe("closed");

		await expect(
			cb.execute(async () => {
				throw new Error("timeout");
			}, 1100),
		).rejects.toThrow("timeout");
		expect(cb.getState(1100)).toBe("open");

		// Fast-fail while open
		await expect(cb.execute(async () => "ok", 2000)).rejects.toThrow(/open/);

		// After resetTimeoutMs, probe succeeds and closes circuit
		expect(cb.getState(7000)).toBe("half_open");
		expect(await cb.execute(async () => "recovered", 7000)).toBe("recovered");
		expect(cb.getState(7000)).toBe("closed");
	});
});
