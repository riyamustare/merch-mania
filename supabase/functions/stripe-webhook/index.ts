// Receives Stripe webhooks. It only verifies and records: the event is stored
// in `webhook_events` (unique per event id, so Stripe's retries are no-ops) and
// queued on pgmq `payment_events`. pg_cron drains the queue and applies the
// event to the order idempotently (private.apply_stripe_event).
//
// Answering fast with 2xx matters: Stripe retries anything slower than ~10s or
// non-2xx for up to three days. We return 5xx only when the event could not be
// stored, so Stripe redelivers it.
//
// Env: STRIPE_WEBHOOK_SECRET (whsec_…; several comma-separated during rotation)
//      SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
// No npm imports: signature verification is ~30 lines of WebCrypto.

const TOLERANCE_SECONDS = 300;
const MAX_BODY_BYTES = 512 * 1024;
const encoder = new TextEncoder();

function env(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Stripe's scheme: header `t=<unix>,v1=<hex>[,v1=…]`, where v1 is
 * HMAC-SHA256(secret, `${t}.${rawBody}`). Rejects stale timestamps (replays).
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secrets: string[],
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!header) return false;
  let t: number | null = null;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s.trim());
    if (k === "t" && v && /^\d+$/.test(v)) t = Number(v);
    else if (k === "v1" && v) sigs.push(v.toLowerCase());
  }
  if (t === null || sigs.length === 0 || Math.abs(nowSeconds - t) > TOLERANCE_SECONDS) return false;
  for (const secret of secrets) {
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const expected = toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(`${t}.${rawBody}`)));
    if (sigs.some((s) => timingSafeEqual(s, expected))) return true;
  }
  return false;
}

async function ingest(event: { id: string; type: string }, payload: unknown, requestId: string): Promise<{ duplicate: boolean }> {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const res = await fetch(`${env("SUPABASE_URL").replace(/\/$/, "")}/rest/v1/rpc/webhook_ingest`, {
    method: "POST",
    headers: {
      apikey: key,
      ...(key.startsWith("eyJ") ? { authorization: `Bearer ${key}` } : {}),
      "content-type": "application/json",
      "x-request-id": requestId,
    },
    body: JSON.stringify({ p_provider: "stripe", p_event_id: event.id, p_type: event.type, p_payload: payload }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`webhook_ingest: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return await res.json();
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

Deno.serve(async (req) => {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return json(413, { error: "payload_too_large" });
  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json(413, { error: "payload_too_large" });

  const secrets = env("STRIPE_WEBHOOK_SECRET").split(",").map((s) => s.trim()).filter(Boolean);
  if (!(await verifyStripeSignature(raw, req.headers.get("stripe-signature"), secrets))) {
    console.warn(JSON.stringify({ level: "warn", msg: "stripe signature rejected", requestId }));
    return json(400, { error: "invalid_signature" });
  }

  let event: { id?: unknown; type?: unknown; object?: unknown };
  try {
    event = JSON.parse(raw);
  } catch {
    return json(400, { error: "invalid_json" });
  }
  if (typeof event.id !== "string" || typeof event.type !== "string" || event.object !== "event") {
    return json(400, { error: "invalid_event" });
  }

  try {
    const r = await ingest({ id: event.id, type: event.type }, event, requestId);
    console.log(JSON.stringify({ level: "info", msg: "stripe event stored", requestId, eventId: event.id, type: event.type, duplicate: r.duplicate }));
    return json(200, { received: true, duplicate: r.duplicate });
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "stripe event not stored", requestId, eventId: event.id, error: String(err) }));
    return json(500, { error: "storage_failed" });
  }
});
