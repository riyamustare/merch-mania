import "server-only";
import type { Redis } from "@upstash/redis";
import { getRedis } from "./redis";

/** Cache keys shared by both apps. Bump the version suffix when the shape changes. */
export const CACHE_KEYS = {
  authSettings: "settings:auth:v1",
  storeSettings: "settings:store:v1",
} as const;
export type CacheKey = (typeof CACHE_KEYS)[keyof typeof CACHE_KEYS];

/**
 * Read-through cache: Redis first, then `load()` (the DB), stored with a TTL.
 * Admin saves call `invalidate()` so changes show up immediately; the TTL only
 * bounds staleness if an invalidation is ever missed.
 */
export async function cached<T>(
  key: CacheKey,
  ttlSeconds: number,
  load: () => Promise<T>,
  redis: Redis | null = getRedis(),
): Promise<T> {
  if (redis) {
    try {
      const hit = await redis.get<string>(key);
      if (typeof hit === "string") return JSON.parse(hit) as T;
    } catch (err) {
      console.error(`[cache] read ${key} failed, falling back to source`, err);
    }
  }
  const value = await load();
  if (redis) {
    try {
      await redis.set(key, JSON.stringify(value), { ex: ttlSeconds });
    } catch (err) {
      console.error(`[cache] write ${key} failed`, err);
    }
  }
  return value;
}

export async function invalidate(key: CacheKey, redis: Redis | null = getRedis()): Promise<void> {
  if (!redis) return;
  await redis.del(key);
}
