import { FastifyInstance } from "fastify";
import { z } from "zod";
const organizationSchema = z.object({
	id: z.string().uuid(),
	name: z.string(),
	slug: z.string(),
	created_at: z.date(),
});
export async function OrganizationRoutes(app: FastifyInstance) {
	app.post("/organizations", async (req, rep) => {});
}
