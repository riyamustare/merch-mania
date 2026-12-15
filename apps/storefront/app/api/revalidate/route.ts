import { createHash, timingSafeEqual } from "node:crypto";
import { normalizeTags } from "@ecom/core";
import { revalidateRequest } from "@ecom/validation";
import { revalidateTag } from "next/cache";
import type { NextRequest } from "next/server";

const digest = (s: string) => createHash("sha256").update(s).digest();

function authorized(request: NextRequest): boolean {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret || secret.length < 16) return false;
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  return timingSafeEqual(digest(given), digest(secret));
}

/**
 * Drops cached catalog pages/data by tag. Called by the revalidate-worker edge
 * function (draining the database's queue) and by admin saves.
 *
 * mode "stale" (default): the next visitor gets the cached copy while a fresh
 * one renders. "expire": the next visitor waits for fresh data.
 */
export async function POST(request: NextRequest) {
  if (!authorized(request)) return Response.json({ error: "unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const parsed = revalidateRequest.safeParse(body);
  if (!parsed.success) return Response.json({ error: "invalid request", issues: parsed.error.issues }, { status: 400 });

  const tags = normalizeTags(parsed.data.tags);
  for (const tag of tags) revalidateTag(tag, parsed.data.mode === "expire" ? { expire: 0 } : "max");
  return Response.json({ revalidated: tags, mode: parsed.data.mode }, { headers: { "cache-control": "no-store" } });
}
