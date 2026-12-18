export class AppError extends Error {
	constructor(
		public readonly statusCode: number,
		public readonly code: string,
		message: string,
		public readonly details?: unknown,
	) {
		super(message);
		this.name = "AppError";
	}

	static badRequest(message: string, details?: unknown) {
		return new AppError(400, "BAD_REQUEST", message, details);
	}

	static unauthorized(message = "Authentication required") {
		return new AppError(401, "UNAUTHORIZED", message);
	}

	static forbidden(message = "Insufficient permissions") {
		return new AppError(403, "FORBIDDEN", message);
	}

	static notFound(resource: string) {
		return new AppError(404, "NOT_FOUND", `${resource} not found`);
	}

	static conflict(message: string) {
		return new AppError(409, "CONFLICT", message);
	}

	static tooManyRequests(message = "Rate limit exceeded", details?: unknown) {
		return new AppError(429, "RATE_LIMITED", message, details);
	}

	static serviceUnavailable(message = "Upstream service unavailable") {
		return new AppError(503, "SERVICE_UNAVAILABLE", message);
	}
}
