import type { FastifyError, FastifyInstance } from "fastify";
import { ZodError } from "zod";
export class AppError extends Error {
	constructor(
		public statusCode: number,
		public code: string,
		message: string,
	) {
		super(message);
	}
}
export function registerErrorHandler(app: FastifyInstance) {
	app.setErrorHandler((error: FastifyError, req, rep) => {
		if (error instanceof ZodError) {
			return rep.status(400).send({
				error: {
					code: "VALIDATION_ERROR",
					message: "invalid input",
					details: error.flatten(),
				},
			});
		}

		if (error instanceof AppError) {
			return rep.status(error.statusCode).send({
				error: { code: error.code, message: error.message },
			});
		}

		if ((error as { code?: string }).code === "23505") {
			return rep.status(409).send({
				error: { code: "CONFLICT", message: "resource already exists" },
			});
		}

		req.log.error({ error }, "unhandled error");
		return rep.status(500).send({
			error: {
				code: "INTERNAL_SERVER_ERROR",
				message: "internal server error",
			},
		});
	});
}
