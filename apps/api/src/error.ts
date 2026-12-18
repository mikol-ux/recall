import { AppError } from "@recall/shared";
import type { FastifyError, FastifyInstance } from "fastify";
import { ZodError } from "zod";

export { AppError };

export function registerErrorHandler(app: FastifyInstance) {
	app.setErrorHandler((error: FastifyError | AppError, req, rep) => {
		if (error instanceof ZodError) {
			return rep.status(400).send({
				error: {
					code: "VALIDATION_ERROR",
					message: "Invalid input",
					details: error.flatten(),
				},
			});
		}

		if (error instanceof AppError) {
			return rep.status(error.statusCode).send({
				error: {
					code: error.code,
					message: error.message,
					...(error.details !== undefined ? { details: error.details } : {}),
				},
			});
		}

		const pgCode = (error as { code?: string }).code;
		if (pgCode === "23505") {
			return rep.status(409).send({
				error: { code: "CONFLICT", message: "Resource already exists" },
			});
		}
		if (pgCode === "23503") {
			return rep.status(404).send({
				error: { code: "NOT_FOUND", message: "Referenced resource not found" },
			});
		}

		if (error.statusCode && error.statusCode < 500) {
			return rep.status(error.statusCode).send({
				error: {
					code: error.code ?? "BAD_REQUEST",
					message: error.message,
				},
			});
		}

		req.log.error({ err: error, reqId: req.id }, "Unhandled error");
		return rep.status(500).send({
			error: {
				code: "INTERNAL_SERVER_ERROR",
				message: "Internal server error",
			},
		});
	});

	app.setNotFoundHandler((req, rep) => {
		return rep.status(404).send({
			error: {
				code: "NOT_FOUND",
				message: `Route ${req.method} ${req.url} not found`,
			},
		});
	});
}
