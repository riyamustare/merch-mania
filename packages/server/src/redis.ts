import "server-only";
import { Redis } from "@upstash/redis";

let client: Redis | null | undefined;

/**
 * Upstash Redis (REST), shared by both apps. Returns null when not configured,
 * which is allowed only outside production: callers then fall back to direct
 * DB reads (cache) or allow the request (rate limits) and log a warning.
 */
export function getRedis(): Redis | null {
  if (client !== undefined) return client;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    if (process.env.NODE_ENV === "production" && process.env.ALLOW_MISSING_REDIS !== "1") {
      throw new Error("UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN must be set in production");
    }
    console.warn("[redis] not configured: caching and rate limiting are disabled");
    client = null;
    return client;
  }
  client = new Redis({ url, token, automaticDeserialization: false });
  return client;
}
