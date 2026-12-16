// Shared helpers for the cart/checkout load tests.
import { check } from "k6";
import crypto from "k6/crypto";
import http from "k6/http";

export const BASE = (__ENV.BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
// Only used in setup() to look up fixture variant ids (public catalogue data, anon key).
export const SUPABASE_URL = (__ENV.SUPABASE_URL || "http://127.0.0.1:54321").replace(/\/$/, "");
export const SUPABASE_ANON_KEY = __ENV.SUPABASE_ANON_KEY || "sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH";

// A Bay Area address: every delivery method is in zone.
export const ADDRESS = { fullName: "Load Tester", line1: "1 Market St", city: "San Francisco", region: "CA", postalCode: "94105", country: "US" };

const JSON_HEADERS = { "content-type": "application/json", origin: BASE };

export function uuidv4() {
  const b = new Uint8Array(crypto.randomBytes(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Variant ids whose SKU starts with `prefix` (fixtures: LOAD-CHK, LOAD-FLASH), or any active ones. */
export function variantIds(prefix, limit = 300) {
  const filter = prefix ? `&sku=like.${encodeURIComponent(prefix)}*` : "";
  const res = http.get(`${SUPABASE_URL}/rest/v1/product_variants?select=id,sku&is_active=eq.true${filter}&limit=${limit}`, {
    headers: { apikey: SUPABASE_ANON_KEY },
  });
  if (res.status !== 200) throw new Error(`variant lookup failed: ${res.status} ${res.body}`);
  const ids = res.json().map((v) => v.id);
  if (ids.length === 0) throw new Error(`no variants for ${prefix} — run tests/load/fixtures/checkout.sql first`);
  return ids;
}

export function post(path, body, tags) {
  return http.post(`${BASE}${path}`, JSON.stringify(body), { headers: JSON_HEADERS, tags });
}

export function json(res) {
  try {
    return res.json();
  } catch (_) {
    return null;
  }
}

/** Each iteration is a new guest: drop the previous iteration's cart cookie. */
export function newGuest() {
  http.cookieJar().clear(BASE);
}

export function addToCart(variantId, qty = 1) {
  const res = post("/api/cart/items", { variantId, qty, mode: "add" }, { name: "cart_add" });
  check(res, { "add to cart 200": (r) => r.status === 200 });
  return res;
}

/** Quote for ADDRESS, then for the chosen method: what the checkout page does. */
export function quoteFor(methodCode = "standard") {
  let res = post("/api/checkout/quote", { address: ADDRESS }, { name: "checkout_quote" });
  let q = json(res);
  if (res.status !== 200 || !q) return { res, quote: null };
  const method = q.delivery_methods.find((m) => m.code === methodCode);
  if (!method) return { res, quote: q };
  res = post("/api/checkout/quote", { address: ADDRESS, deliveryMethodId: method.id }, { name: "checkout_quote" });
  q = json(res);
  return { res, quote: res.status === 200 ? q : null };
}

export function placeOrder(quote, key, provider = "cod") {
  return post(
    "/api/checkout/place",
    {
      idempotencyKey: key,
      paymentProvider: provider,
      deliveryMethodId: quote.delivery_method_id,
      expectedTotalCents: quote.total_cents,
      address: ADDRESS,
      contact: { email: `load+${key.slice(0, 8)}@example.com` },
    },
    { name: "place_order" },
  );
}

/**
 * Builds `n` guest carts holding one unit of a variant from `variants`, in
 * parallel batches, each with its own cookie jar. Returns the cart tokens.
 * Used in setup(): in a real burst, shoppers filled their carts earlier.
 */
export function prepareCarts(n, variants, batchSize = 50) {
  const tokens = [];
  for (let start = 0; start < n; start += batchSize) {
    const reqs = [];
    for (let i = start; i < Math.min(n, start + batchSize); i++) {
      reqs.push({
        method: "POST",
        url: `${BASE}/api/cart/items`,
        body: JSON.stringify({ variantId: variants[i % variants.length], qty: 1, mode: "add" }),
        params: { headers: JSON_HEADERS, jar: new http.CookieJar(), tags: { name: "setup_cart" } },
      });
    }
    for (const res of http.batch(reqs)) {
      const c = res.cookies.cart_token;
      if (res.status !== 200 || !c || !c[0]) throw new Error(`cart setup failed: ${res.status} ${res.body}`);
      tokens.push(c[0].value);
    }
  }
  return tokens;
}

/** The final quote for a prepared cart (address + method), as the checkout page shows it. */
export function quoteCart(token, methodCode = "standard") {
  const params = (name) => ({ headers: JSON_HEADERS, jar: new http.CookieJar(), cookies: { cart_token: token }, tags: { name } });
  let res = http.post(`${BASE}/api/checkout/quote`, JSON.stringify({ address: ADDRESS }), params("setup_quote"));
  const first = json(res);
  if (res.status !== 200 || !first) throw new Error(`quote failed: ${res.status} ${res.body}`);
  const method = first.delivery_methods.find((m) => m.code === methodCode);
  res = http.post(`${BASE}/api/checkout/quote`, JSON.stringify({ address: ADDRESS, deliveryMethodId: method.id }), params("setup_quote"));
  return json(res);
}

/** place_order for a prepared cart token. */
export function placeWithToken(token, quote, key, provider = "cod") {
  return http.post(
    `${BASE}/api/checkout/place`,
    JSON.stringify({
      idempotencyKey: key,
      paymentProvider: provider,
      deliveryMethodId: quote.delivery_method_id,
      expectedTotalCents: quote.total_cents,
      address: ADDRESS,
      contact: { email: `load+${key.slice(0, 8)}@example.com` },
    }),
    { headers: JSON_HEADERS, jar: new http.CookieJar(), cookies: { cart_token: token }, tags: { name: "place_order" } },
  );
}
