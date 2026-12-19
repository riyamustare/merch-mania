// A small stateful stand-in for the parts of the Razorpay API this app uses
// (Razorpay publishes no official mock, unlike stripe-mock).
//
//   POST /v1/orders                     GET /v1/orders/:id
//   GET  /v1/orders/:id/payments        POST /v1/payments/:id/refund
//   GET  /v1/payments/:id/refunds
//   POST /_mock/orders/:id/pay  {"status":"captured"|"failed"}  (test hook: the shopper pays)
//
// Unit tests start it in-process (startRazorpayMock). Local dev and e2e run it
// from infra/docker-compose.dev.yml: `node razorpay-mock.ts` (Node >= 22.18
// strips the types). Like Razorpay, it requires Basic auth with a key id and
// secret, and amounts are in the currency's smallest unit.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";

type Json = Record<string, unknown>;

interface Order { id: string; entity: "order"; amount: number; amount_paid: number; amount_due: number; currency: string; receipt: string | null; status: string; notes: Json; created_at: number }
interface Payment { id: string; entity: "payment"; amount: number; currency: string; status: string; order_id: string; notes: Json; method: string; amount_refunded: number; error_description: string | null; created_at: number }
interface Refund { id: string; entity: "refund"; amount: number; currency: string; payment_id: string; receipt: string | null; notes: Json; status: string; created_at: number }

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const rid = (prefix: string) => prefix + Array.from(randomBytes(14), (b) => ALNUM[b % ALNUM.length]).join("");
const now = () => Math.floor(Date.now() / 1000);

export function createRazorpayMockHandler() {
  const orders = new Map<string, Order>();
  const payments = new Map<string, Payment>();
  const refunds = new Map<string, Refund>();

  // Returns true so handlers can `return send(...)`.
  const send = (res: ServerResponse, status: number, body: unknown): true => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
    return true;
  };
  const fail = (res: ServerResponse, status: number, description: string, code = "BAD_REQUEST_ERROR") =>
    send(res, status, { error: { code, description } });

  async function readBody(req: IncomingMessage): Promise<Json> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (chunks.length === 0) return {};
    try {
      const v: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      return v && typeof v === "object" ? (v as Json) : {};
    } catch {
      return {};
    }
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<true> {
    const url = new URL(req.url ?? "/", "http://mock");
    const parts = url.pathname.split("/").filter(Boolean);
    const method = req.method ?? "GET";

    if (method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });

    // Test hook (no auth): the shopper completes or fails a payment for an order.
    if (method === "POST" && parts[0] === "_mock" && parts[1] === "orders" && parts[3] === "pay") {
      const o = orders.get(parts[2] ?? "");
      if (!o) return fail(res, 404, "The id provided does not exist");
      const body = await readBody(req);
      const status = body.status === "failed" ? "failed" : "captured";
      const p: Payment = {
        id: rid("pay_"), entity: "payment", amount: o.amount, currency: o.currency, status, order_id: o.id, notes: o.notes,
        method: "card", amount_refunded: 0, error_description: status === "failed" ? "Payment declined by the bank" : null, created_at: now(),
      };
      payments.set(p.id, p);
      if (status === "captured") Object.assign(o, { status: "paid", amount_paid: o.amount, amount_due: 0 });
      else if (o.status === "created") o.status = "attempted";
      return send(res, 200, { payment: p, order: o });
    }

    const auth = req.headers.authorization ?? "";
    const [user, secret] = Buffer.from(auth.replace(/^Basic /, ""), "base64").toString("utf8").split(":");
    if (!auth.startsWith("Basic ") || !user?.startsWith("rzp_") || !secret) {
      return fail(res, 401, "Authentication failed");
    }
    if (parts[0] !== "v1") return fail(res, 404, "The requested URL was not found on the server.", "NOT_FOUND");

    // POST /v1/orders
    if (method === "POST" && parts[1] === "orders" && parts.length === 2) {
      const b = await readBody(req);
      if (!Number.isInteger(b.amount) || (b.amount as number) < 100) return fail(res, 400, "The amount must be atleast INR 1.00");
      if (typeof b.currency !== "string" || !/^[A-Z]{3}$/.test(b.currency)) return fail(res, 400, "The currency field is invalid.");
      if (b.receipt != null && (typeof b.receipt !== "string" || b.receipt.length > 40)) return fail(res, 400, "The receipt may not be greater than 40 characters.");
      const o: Order = {
        id: rid("order_"), entity: "order", amount: b.amount as number, amount_paid: 0, amount_due: b.amount as number,
        currency: b.currency, receipt: (b.receipt as string | undefined) ?? null, status: "created",
        notes: (b.notes as Json | undefined) ?? {}, created_at: now(),
      };
      orders.set(o.id, o);
      return send(res, 200, o);
    }

    // GET /v1/orders/:id and /v1/orders/:id/payments
    if (method === "GET" && parts[1] === "orders" && parts[2]) {
      const o = orders.get(parts[2]);
      if (!o) return fail(res, 400, "The id provided does not exist");
      if (parts[3] === "payments") {
        const items = [...payments.values()].filter((p) => p.order_id === o.id);
        return send(res, 200, { entity: "collection", count: items.length, items });
      }
      return send(res, 200, o);
    }

    // POST /v1/payments/:id/refund and GET /v1/payments/:id/refunds
    if (parts[1] === "payments" && parts[2]) {
      const p = payments.get(parts[2]);
      if (!p) return fail(res, 400, "The id provided does not exist");
      if (method === "GET" && parts[3] === "refunds") {
        // Like Razorpay: newest first, 10 per page unless ?count= (max 100), ?skip= to page.
        const all = [...refunds.values()].filter((r) => r.payment_id === p.id).reverse();
        const count = Math.min(Math.max(Number(url.searchParams.get("count") ?? 10) || 10, 1), 100);
        const skip = Math.max(Number(url.searchParams.get("skip") ?? 0) || 0, 0);
        const items = all.slice(skip, skip + count);
        return send(res, 200, { entity: "collection", count: items.length, items });
      }
      if (method === "POST" && parts[3] === "refund") {
        if (p.status !== "captured" && p.status !== "refunded") return fail(res, 400, "The payment has not been captured");
        const b = await readBody(req);
        const amount = b.amount === undefined ? p.amount - p.amount_refunded : b.amount;
        if (!Number.isInteger(amount) || (amount as number) < 100) return fail(res, 400, "The amount must be atleast INR 1.00");
        if ((amount as number) > p.amount - p.amount_refunded) return fail(res, 400, "The refund amount provided is greater than amount captured");
        const r: Refund = {
          id: rid("rfnd_"), entity: "refund", amount: amount as number, currency: p.currency, payment_id: p.id,
          receipt: (b.receipt as string | undefined) ?? null, notes: (b.notes as Json | undefined) ?? {}, status: "processed", created_at: now(),
        };
        refunds.set(r.id, r);
        p.amount_refunded += r.amount;
        if (p.amount_refunded === p.amount) p.status = "refunded";
        return send(res, 200, r);
      }
    }
    return fail(res, 404, "The requested URL was not found on the server.", "NOT_FOUND");
  };
}

/** Starts the mock on a port (0 = any free port); resolves with its base URL. */
export async function startRazorpayMock(port = 0, host = "127.0.0.1"): Promise<{ url: string; server: Server }> {
  const handle = createRazorpayMockHandler();
  const server = createServer((req, res) => {
    void handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  const addr = server.address();
  const actual = typeof addr === "object" && addr ? addr.port : port;
  return { url: `http://${host}:${String(actual)}`, server };
}

// Run directly: node razorpay-mock.ts [port]
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT ?? process.argv[2] ?? 12112);
  void startRazorpayMock(port, "0.0.0.0").then(({ url }) => { process.stdout.write(`razorpay-mock listening on ${url}\n`); });
}
