import "server-only";
import { createHash } from "node:crypto";
import { Ratelimit } from "@upstash/ratelimit";
import type { Redis } from "@upstash/redis";
import { getRedis } from "./redis";

type Window = `${number} ${"s" | "m" | "h"}`;

/**
 * Named limits. Each check consumes from BOTH an IP bucket and an identifier
 * bucket (email/phone, hashed), so neither a single IP spraying many accounts
 * nor many IPs hammering one account gets through.
 */
export const LIMITS = {
  "auth.password": { ip: [20, "15 m"], id: [5, "15 m"] },
  "auth.otp_send": { ip: [10, "15 m"], id: [5, "15 m"] },
  "auth.otp_verify": { ip: [30, "15 m"], id: [10, "15 m"] },
  "auth.signup": { ip: [10, "1 h"], id: [5, "1 h"] },
  "auth.password_reset": { ip: [10, "1 h"], id: [3, "1 h"] },
  "admin.login": { ip: [20, "15 m"], id: [5, "15 m"] },
  "admin.mfa_verify": { ip: [30, "15 m"], id: [10, "15 m"] },
  // Search + suggestions (typing fires a request per pause). Per IP only.
  "catalog.search": { ip: [120, "1 m"], id: [120, "1 m"] },
  // Cart writes: id = cart token / user id. Generous: steppers fire per click.
  "cart.write": { ip: [300, "1 m"], id: [120, "1 m"] },
  // Quotes recompute on every checkout field change.
  "checkout.quote": { ip: [240, "1 m"], id: [120, "1 m"] },
  // Placing orders: retries with the same idempotency key also count.
  "checkout.place": { ip: [30, "1 m"], id: [10, "1 m"] },
} as const satisfies Record<string, { ip: readonly [number, Window]; id: readonly [number, Window] }>;
export type LimitName = keyof typeof LIMITS;

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the most restrictive bucket resets (0 when ok). */
  retryAfterSeconds: number;
}

/** Identifiers are hashed so Redis never holds raw emails or phone numbers. */
export function hashIdentifier(identifier: string): string {
  return createHash("sha256").update(identifier.trim().toLowerCase()).digest("hex").slice(0, 32);
}

const limiters = new Map<string, Ratelimit>();

function limiter(redis: Redis, key: string, [tokens, window]: readonly [number, Window]): Ratelimit {
  let l = limiters.get(key);
  if (!l) {
    l = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(tokens, window), prefix: `rl:${key}`, analytics: false });
    limiters.set(key, l);
  }
  return l;
}

/**
 * IPs exempt from rate limits (`RATE_LIMIT_ALLOWLIST`, comma-separated), e.g.
 * the load-test generators on staging. Never put shared or proxy IPs here.
 */
export function isAllowlisted(ip: string, raw = process.env.RATE_LIMIT_ALLOWLIST): boolean {
  if (!raw) return false;
  return raw.split(",").some((entry) => entry.trim() === ip);
}

export async function checkRateLimit(
  name: LimitName,
  input: { ip: string; identifier?: string | undefined },
  redis: Redis | null = getRedis(),
): Promise<RateLimitResult> {
  if (!redis || isAllowlisted(input.ip)) return { ok: true, retryAfterSeconds: 0 };
  const cfg = LIMITS[name];
  try {
    const checks = [limiter(redis, `${name}:ip`, cfg.ip).limit(input.ip)];
    if (input.identifier) checks.push(limiter(redis, `${name}:id`, cfg.id).limit(hashIdentifier(input.identifier)));
    const results = await Promise.all(checks);
    const blocked = results.filter((r) => !r.success);
    if (blocked.length === 0) return { ok: true, retryAfterSeconds: 0 };
    const resetMs = Math.max(...blocked.map((r) => r.reset)) - Date.now();
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(resetMs / 1000)) };
  } catch (err) {
    // Fail open: a Redis outage must not lock every shopper out. Supabase Auth's
    // own per-IP limits still apply behind us.
    console.error(`[ratelimit] ${name} check failed, allowing request`, err);
    return { ok: true, retryAfterSeconds: 0 };
  }
}

export function rateLimitMessage(r: RateLimitResult): string {
  const minutes = Math.ceil(r.retryAfterSeconds / 60);
  return `Too many attempts. Please try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}
