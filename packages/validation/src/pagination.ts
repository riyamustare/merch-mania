import { z } from "zod";

/**
 * Keyset (cursor) pagination. The cursor encodes the sort key + id of the last
 * row seen; the next page is `WHERE (sort, id) < (cursor.sort, cursor.id)`.
 * Never OFFSET on large tables.
 */
export const keysetCursor = z.object({
  /** Value of the sort column of the last row (ISO timestamp, number or string). */
  k: z.union([z.string(), z.number()]),
  /** Tie-breaker: id of the last row. */
  id: z.uuid(),
});
export type KeysetCursor = z.infer<typeof keysetCursor>;

export function encodeCursor(cursor: KeysetCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

/** Returns null for missing or tampered cursors (callers then start from the first page). */
export function decodeCursor(raw: string | null | undefined): KeysetCursor | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const result = keysetCursor.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export const pageSize = z.coerce.number().int().min(1).max(100).default(25);

export const listQuery = z.object({
  cursor: z.string().max(500).optional(),
  limit: pageSize,
});
