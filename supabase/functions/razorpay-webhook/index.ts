// Receives Razorpay webhooks. Same design as stripe-webhook: it only verifies
// and records. The event is stored in `webhook_events` (unique per event id, so
// Razorpay's retries are no-ops) and queued on pgmq `payment_events`; pg_cron
// drains the queue and applies it idempotently (private.apply_razorpay_event).
//
// Razorpay retries non-2xx responses (and anything slower than 5s), so we
// answer fast and return 5xx only when the event could not be stored.
//
// Subscribe the webhook to: payment.captured, payment.failed, order.paid.
//
// Env: RAZORPAY_WEBHOOK_SECRET (the secret you typed when creating the webhook in
//      the Razorpay Dashboard; several comma-separated during rotation)
//      SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
// No npm imports: signature verification is a few lines of WebCrypto.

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
 * Razorpay's scheme: header `X-Razorpay-Signature` is the hex
 * HMAC-SHA256(webhook secret, raw body). There is no timestamp in the
 * signature; replays are harmless because each event id is stored once and
 * applying an event is idempotent.
 */
export async function verifyRazorpaySignature(rawBody: string, header: string | null, secrets: string[]): Promise<boolean> {
  if (!header) return false;
  const sig = header.trim().toLowerCase();
  for (const secret of secrets) {
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const expected = toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
    if (timingSafeEqual(sig, expected)) return true;
  }
  return false;
}

async function sha256Hex(s: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(s)));
}

async function ingest(eventId: string, type: string, payload: unknown, requestId: string): Promise<{ duplicate: boolean }> {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const res = await fetch(`${env("SUPABASE_URL").replace(/\/$/, "")}/rest/v1/rpc/webhook_ingest`, {
    method: "POST",
    headers: {
      apikey: key,
      ...(key.startsWith("eyJ") ? { authorization: `Bearer ${key}` } : {}),
      "content-type": "application/json",
      "x-request-id": requestId,
    },
    body: JSON.stringify({ p_provider: "razorpay", p_event_id: eventId, p_type: type, p_payload: payload }),
    signal: AbortSignal.timeout(4_000),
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

  const secrets = env("RAZORPAY_WEBHOOK_SECRET").split(",").map((s) => s.trim()).filter(Boolean);
  if (!(await verifyRazorpaySignature(raw, req.headers.get("x-razorpay-signature"), secrets))) {
    console.warn(JSON.stringify({ level: "warn", msg: "razorpay signature rejected", requestId }));
    return json(400, { error: "invalid_signature" });
  }

  let event: { entity?: unknown; event?: unknown };
  try {
    event = JSON.parse(raw);
  } catch {
    return json(400, { error: "invalid_json" });
  }
  if (event.entity !== "event" || typeof event.event !== "string") {
    return json(400, { error: "invalid_event" });
  }

  // Razorpay sends a unique id per event in this header (the same on retries).
  // Fall back to a hash of the signed body so a redelivery still deduplicates.
  const header = req.headers.get("x-razorpay-event-id");
  const eventId = header && /^[A-Za-z0-9_-]{1,100}$/.test(header) ? header : `sha256_${await sha256Hex(raw)}`;

  try {
    const r = await ingest(eventId, event.event, event, requestId);
    console.log(JSON.stringify({ level: "info", msg: "razorpay event stored", requestId, eventId, type: event.event, duplicate: r.duplicate }));
    return json(200, { received: true, duplicate: r.duplicate });
  } catch (err) {
    console.error(JSON.stringify({ level: "error", msg: "razorpay event not stored", requestId, eventId, error: String(err) }));
    return json(500, { error: "storage_failed" });
  }
});
