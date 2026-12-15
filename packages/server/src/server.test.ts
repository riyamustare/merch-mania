import { randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";
import { describe, expect, it, vi } from "vitest";
import { cached, invalidate, CACHE_KEYS } from "./cache";
import { providerConfigBody, syncSupabaseAuthProviders } from "./management-api";
import { checkRateLimit, hashIdentifier, rateLimitMessage } from "./ratelimit";
import { clientIp, requestId } from "./request";

// Real Redis behind the Upstash REST protocol (infra/docker-compose.dev.yml, CI service).
const url = process.env.UPSTASH_REDIS_REST_URL ?? "http://127.0.0.1:8079";
const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? "local-upstash-token";
const redis = new Redis({ url, token, automaticDeserialization: false });

const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });

describe("rate limiting (real Redis)", () => {
  it("allows up to the identifier limit, then blocks with a retry-after", async () => {
    const identifier = `${randomUUID()}@example.com`;
    const ip = `10.0.0.${Math.floor(Math.random() * 250)}-${randomUUID()}`;
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await checkRateLimit("auth.password", { ip, identifier }, redis));
    expect(results.slice(0, 5).every((r) => r.ok)).toBe(true);
    expect(results[5]?.ok).toBe(false);
    expect(results[5]?.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("blocks an IP spraying many identifiers", async () => {
    const ip = `ip-${randomUUID()}`;
    let blocked = false;
    for (let i = 0; i < 21; i++) {
      const r = await checkRateLimit("auth.password", { ip, identifier: `${randomUUID()}@x.co` }, redis);
      if (!r.ok) blocked = true;
    }
    expect(blocked).toBe(true);
  });

  it("identifier buckets are case-insensitive and hashed", () => {
    expect(hashIdentifier(" Jane@Example.com ")).toBe(hashIdentifier("jane@example.com"));
    expect(hashIdentifier("jane@example.com")).not.toContain("jane");
  });

  it("allows when Redis is not configured", async () => {
    expect(await checkRateLimit("auth.password", { ip: "1.1.1.1" }, null)).toEqual({ ok: true, retryAfterSeconds: 0 });
  });

  it("fails open when Redis is down", async () => {
    const down = new Redis({ url: "http://127.0.0.1:1", token: "x", retry: false });
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await checkRateLimit("auth.otp_send", { ip: `x-${randomUUID()}`, identifier: "a" }, down)).ok).toBe(true);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("formats a friendly message", () => {
    expect(rateLimitMessage({ ok: false, retryAfterSeconds: 61 })).toBe("Too many attempts. Please try again in 2 minutes.");
    expect(rateLimitMessage({ ok: false, retryAfterSeconds: 30 })).toBe("Too many attempts. Please try again in 1 minute.");
  });
});

describe("settings cache (real Redis)", () => {
  it("reads through, serves hits, and invalidates", async () => {
    await invalidate(CACHE_KEYS.authSettings, redis);
    const load = vi.fn().mockResolvedValueOnce({ v: 1 }).mockResolvedValueOnce({ v: 2 });
    expect(await cached(CACHE_KEYS.authSettings, 60, load, redis)).toEqual({ v: 1 });
    expect(await cached(CACHE_KEYS.authSettings, 60, load, redis)).toEqual({ v: 1 });
    expect(load).toHaveBeenCalledTimes(1);
    await invalidate(CACHE_KEYS.authSettings, redis);
    expect(await cached(CACHE_KEYS.authSettings, 60, load, redis)).toEqual({ v: 2 });
    await invalidate(CACHE_KEYS.authSettings, redis);
  });

  it("falls back to the source without Redis or when Redis is down", async () => {
    expect(await cached(CACHE_KEYS.storeSettings, 60, () => Promise.resolve(42), null)).toBe(42);
    const down = new Redis({ url: "http://127.0.0.1:1", token: "x", retry: false });
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await cached(CACHE_KEYS.storeSettings, 60, () => Promise.resolve(7), down)).toBe(7);
    spy.mockRestore();
    await expect(invalidate(CACHE_KEYS.storeSettings, null)).resolves.toBeUndefined();
  });
});

describe("request helpers", () => {
  it("clientIp prefers the left-most x-forwarded-for", () => {
    expect(clientIp(headers({ "x-forwarded-for": "203.0.113.5, 10.0.0.1" }))).toBe("203.0.113.5");
    expect(clientIp(headers({ "x-real-ip": "198.51.100.7" }))).toBe("198.51.100.7");
    expect(clientIp(headers({}))).toBe("unknown");
  });
  it("requestId keeps a sane incoming id and replaces junk", () => {
    expect(requestId(headers({ "x-request-id": "abc12345-req" }))).toBe("abc12345-req");
    expect(requestId(headers({ "x-request-id": "bad id;drop" }))).toMatch(/^[0-9a-f-]{36}$/);
    expect(requestId(headers({}))).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("Management API sync", () => {
  const input = { emailEnabled: true, phoneEnabled: false, requireEmailVerification: true, requirePhoneVerification: false };
  const env = { SUPABASE_MANAGEMENT_TOKEN: "sbp_test_token_value", SUPABASE_PROJECT_REF: "abcdefghijklmnopqrst" };

  it("maps settings to Supabase auth config", () => {
    expect(providerConfigBody(input)).toEqual({
      external_email_enabled: true,
      external_phone_enabled: false,
      mailer_autoconfirm: false,
      sms_autoconfirm: true,
    });
  });

  it("skips when not configured", async () => {
    expect(await syncSupabaseAuthProviders(input, { env: {} })).toEqual({ status: "skipped", reason: "Management API not configured" });
  });

  it("PATCHes the project auth config", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200 }));
    const r = await syncSupabaseAuthProviders(input, { env, fetch: fetchMock });
    expect(r.status).toBe("synced");
    const [calledUrl, init] = fetchMock.mock.calls[0] ?? [];
    expect(calledUrl).toBe("https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/config/auth");
    expect(init?.method).toBe("PATCH");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sbp_test_token_value");
  });

  it("reports HTTP failures and network errors", async () => {
    const http = vi.fn<typeof fetch>().mockResolvedValue(new Response("nope", { status: 403 }));
    expect(await syncSupabaseAuthProviders(input, { env, fetch: http })).toEqual({ status: "failed", httpStatus: 403, error: "nope" });
    const net = vi.fn<typeof fetch>().mockRejectedValue(new Error("ECONNRESET"));
    expect(await syncSupabaseAuthProviders(input, { env, fetch: net })).toEqual({ status: "failed", error: "ECONNRESET" });
  });
});
