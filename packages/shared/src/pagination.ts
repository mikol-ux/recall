import { z } from "zod";
import { AppError } from "./errors.js";

const CursorSchema = z.object({
	createdAt: z.string(),
	id: z.string().uuid(),
});

export type Cursor = z.infer<typeof CursorSchema>;

/**
 * Cursor encoding using microsecond-precision timestamps formatted by Postgres (`cursor_ts`).
 * Avoids JS Date millisecond truncation that can skip rows created in the same millisecond.
 */
export function encodeCursor(row: { cursor_ts: string; id: string }): string {
	return Buffer.from(
		JSON.stringify({ createdAt: row.cursor_ts, id: row.id }),
	).toString("base64url");
}

export function decodeCursor(cursor: string): Cursor {
	try {
		const raw = Buffer.from(cursor, "base64url").toString("utf8");
		return CursorSchema.parse(JSON.parse(raw));
	} catch {
		throw new AppError(400, "INVALID_CURSOR", "Pagination cursor is malformed");
	}
}

export const PaginationQuerySchema = z.object({
	limit: z.coerce.number().int().min(1).max(100).default(20),
	cursor: z.string().optional(),
});
