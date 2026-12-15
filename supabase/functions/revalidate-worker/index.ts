// Drains the `storefront_revalidate` queue (filled by catalog triggers) and asks
// the storefront to drop the affected cached pages.
//
// Invoked by pg_cron (private.drain_revalidation_queue, every 5s when the queue
// is non-empty) with the shared `x-worker-secret` header.
//
// Retries: a failed batch is hidden again with exponential backoff
// (10s, 20s, 40s … capped at 10 min). After MAX_ATTEMPTS reads a message moves
// to pgmq's archive (dead-letter), visible on the admin Jobs page.
//
// Env: WORKER_SECRET, STOREFRONT_URL, REVALIDATE_SECRET
//      (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided by the platform).
// No npm imports: four RPC calls over PostgREST keep cold starts fast.

const MAX_ATTEMPTS = 8;
const BATCH = 100;
const MAX_BATCHES = 10;

interface QueueMessage {
  msg_id: number;
  read_ct: number;
  tags: string[];
  request_id: string | null;
}

const encoder = new TextEncoder();
async function safeEqual(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const x = new Uint8Array(da);
  const y = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function env(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

/** Calls a Postgres function through PostgREST with the service role. */
async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const res = await fetch(`${env("SUPABASE_URL").replace(/\/$/, "")}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: key,
      // Legacy JWT keys go in Authorization too; new `sb_secret_` keys are apikey-only.
      ...(key.startsWith("eyJ") ? { authorization: `Bearer ${key}` } : {}),
      "content-type": "application/json",
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`rpc ${name}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

function log(level: "info" | "error", msg: string, extra: Record<string, unknown> = {}) {
  const line = JSON.stringify({ level, msg, fn: "revalidate-worker", ...extra });
  if (level === "error") console.error(line);
  else console.log(line);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const secret = Deno.env.get("WORKER_SECRET");
  if (!secret || !(await safeEqual(req.headers.get("x-worker-secret") ?? "", secret))) {
    return new Response("unauthorized", { status: 401 });
  }

  const storefront = env("STOREFRONT_URL").replace(/\/$/, "");
  const revalidateSecret = env("REVALIDATE_SECRET");

  let processed = 0;
  let failed = 0;
  let deadLettered = 0;

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    let messages: QueueMessage[];
    try {
      messages = (await rpc<QueueMessage[] | null>("revalidation_queue_read", { p_qty: BATCH, p_visibility_seconds: 60 })) ?? [];
    } catch (err) {
      log("error", "queue read failed", { error: String(err) });
      return Response.json({ error: "queue read failed" }, { status: 500 });
    }
    if (messages.length === 0) break;

    const dead = messages.filter((m) => m.read_ct > MAX_ATTEMPTS);
    const live = messages.filter((m) => m.read_ct <= MAX_ATTEMPTS);
    if (dead.length) {
      await rpc("revalidation_queue_dead_letter", { p_msg_ids: dead.map((m) => m.msg_id) });
      deadLettered += dead.length;
      log("error", "dead-lettered revalidation messages", { ids: dead.map((m) => m.msg_id) });
    }
    if (live.length === 0) continue;

    // One request per batch: tags are de-duplicated across messages.
    const tags = [...new Set(live.flatMap((m) => m.tags))];
    const requestIds = [...new Set(live.map((m) => m.request_id).filter(Boolean))];
    let ok = false;
    let detail = "";
    try {
      const res = await fetch(`${storefront}/api/revalidate`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${revalidateSecret}`,
          "content-type": "application/json",
          ...(requestIds[0] ? { "x-request-id": String(requestIds[0]) } : {}),
        },
        body: JSON.stringify({ tags }),
        signal: AbortSignal.timeout(10_000),
      });
      ok = res.ok;
      detail = ok ? "" : `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`;
    } catch (err) {
      detail = err instanceof Error ? err.message : String(err);
    }

    const ids = live.map((m) => m.msg_id);
    if (ok) {
      await rpc("revalidation_queue_ack", { p_msg_ids: ids });
      processed += live.length;
    } else {
      const attempts = Math.max(...live.map((m) => m.read_ct));
      const delay = Math.min(10 * 2 ** (attempts - 1), 600);
      await rpc("revalidation_queue_retry", { p_msg_ids: ids, p_delay_seconds: delay });
      failed += live.length;
      log("error", "storefront revalidate failed; will retry", { detail, attempts, retryInSeconds: delay, requestIds });
      break; // the storefront is unhappy: don't hammer it with the rest
    }
  }

  if (processed || failed || deadLettered) log("info", "drained", { processed, failed, deadLettered });
  return Response.json({ processed, failed, deadLettered });
});
