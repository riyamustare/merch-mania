import "server-only";
import { normalizeTags } from "@ecom/core";

export type RevalidateResult =
  | { status: "revalidated"; tags: string[] }
  | { status: "skipped"; reason: string }
  | { status: "failed"; httpStatus?: number; error: string };

/**
 * Asks the storefront to drop cached pages for `tags` right away. Used by admin
 * saves for instant feedback. Database triggers also queue the same tags for
 * the revalidate-worker, so a failure here only delays the refresh by seconds.
 *
 * Needs STOREFRONT_URL and REVALIDATE_SECRET (shared with the storefront).
 */
export async function revalidateStorefront(
  tags: readonly string[],
  opts: {
    mode?: "stale" | "expire";
    env?: Record<string, string | undefined>;
    fetch?: typeof fetch;
    requestId?: string;
  } = {},
): Promise<RevalidateResult> {
  const env = opts.env ?? process.env;
  const base = env.STOREFRONT_URL;
  const secret = env.REVALIDATE_SECRET;
  if (!base || !secret) return { status: "skipped", reason: "STOREFRONT_URL / REVALIDATE_SECRET not configured" };
  const clean = normalizeTags(tags);
  if (clean.length === 0) return { status: "skipped", reason: "no valid tags" };

  try {
    const res = await (opts.fetch ?? fetch)(`${base.replace(/\/$/, "")}/api/revalidate`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        ...(opts.requestId ? { "x-request-id": opts.requestId } : {}),
      },
      body: JSON.stringify({ tags: clean, mode: opts.mode ?? "stale" }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { status: "failed", httpStatus: res.status, error: (await res.text()).slice(0, 500) };
    return { status: "revalidated", tags: clean };
  } catch (err) {
    return { status: "failed", error: err instanceof Error ? err.message : String(err) };
  }
}
