import { AppError } from "./errors.js";

export interface RetryOptions {
	maxAttempts?: number;
	baseDelayMs?: number;
	maxDelayMs?: number;
	shouldRetry?: (err: unknown) => boolean;
}

export async function retryWithBackoff<T>(
	fn: (attempt: number) => Promise<T>,
	opts: RetryOptions = {},
): Promise<T> {
	const maxAttempts = opts.maxAttempts ?? 3;
	const baseDelayMs = opts.baseDelayMs ?? 150;
	const maxDelayMs = opts.maxDelayMs ?? 5_000;
	const shouldRetry = opts.shouldRetry ?? (() => true);

	let lastError: unknown;
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			return await fn(attempt);
		} catch (err) {
			lastError = err;
			if (attempt >= maxAttempts || !shouldRetry(err)) {
				throw err;
			}
			const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
			// Full jitter avoids synchronized retry storms ("thundering herd")
			const jitter = Math.floor(Math.random() * exp);
			await new Promise((r) => setTimeout(r, jitter));
		}
	}
	throw lastError;
}

export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitBreakerOptions {
	name: string;
	failureThreshold?: number;
	resetTimeoutMs?: number;
	halfOpenMaxAttempts?: number;
}

/**
 * Standard 3-state circuit breaker (closed -> open -> half_open) for isolating
 * failing upstream dependencies such as LLM or embedding APIs.
 */
export class CircuitBreaker {
	private state: CircuitState = "closed";
	private failures = 0;
	private openedAt = 0;
	private halfOpenInFlight = 0;

	private readonly failureThreshold: number;
	private readonly resetTimeoutMs: number;
	private readonly halfOpenMaxAttempts: number;
	public readonly name: string;

	constructor(opts: CircuitBreakerOptions) {
		this.name = opts.name;
		this.failureThreshold = opts.failureThreshold ?? 5;
		this.resetTimeoutMs = opts.resetTimeoutMs ?? 30_000;
		this.halfOpenMaxAttempts = opts.halfOpenMaxAttempts ?? 1;
	}

	getState(now = Date.now()): CircuitState {
		if (this.state === "open" && now - this.openedAt >= this.resetTimeoutMs) {
			return "half_open";
		}
		return this.state;
	}

	async execute<T>(fn: () => Promise<T>, now = Date.now()): Promise<T> {
		const current = this.getState(now);
		if (current === "open") {
			throw AppError.serviceUnavailable(
				`Circuit breaker "${this.name}" is open`,
			);
		}

		if (current === "half_open") {
			if (this.halfOpenInFlight >= this.halfOpenMaxAttempts) {
				throw AppError.serviceUnavailable(
					`Circuit breaker "${this.name}" probe already in flight`,
				);
			}
			this.state = "half_open";
			this.halfOpenInFlight++;
		}

		try {
			const result = await fn();
			this.onSuccess();
			return result;
		} catch (err) {
			this.onFailure(now);
			throw err;
		} finally {
			if (this.halfOpenInFlight > 0) this.halfOpenInFlight--;
		}
	}

	private onSuccess() {
		this.failures = 0;
		this.state = "closed";
	}

	private onFailure(now: number) {
		this.failures++;
		if (this.state === "half_open" || this.failures >= this.failureThreshold) {
			this.state = "open";
			this.openedAt = now;
		}
	}
}
