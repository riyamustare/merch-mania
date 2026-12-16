// Cart scenario (spec §10): add to cart / update cart, 300 concurrent VUs, p95 < 300ms.
//
//   psql "$DATABASE_URL" -f tests/load/fixtures/checkout.sql   # once
//   k6 run -e BASE_URL=https://staging.example.com tests/load/cart.js
//   k6 run -e PROFILE=smoke tests/load/cart.js
//
// Each VU is a shopper with their own guest cart (cookie): views the cart, adds
// items from the catalogue, changes a quantity, sometimes removes a line.
// The generator's IP must be in RATE_LIMIT_ALLOWLIST on the target.
import { check, sleep } from "k6";
import http from "k6/http";
import { addToCart, BASE, json, post, variantIds } from "./lib/shop.js";

const PROFILES = {
  smoke: [{ duration: "10s", target: 30 }, { duration: "30s", target: 30 }],
  full: [{ duration: "30s", target: 300 }, { duration: "2m", target: 300 }, { duration: "15s", target: 0 }],
};

export const options = {
  scenarios: { cart: { executor: "ramping-vus", stages: PROFILES[__ENV.PROFILE || "full"], gracefulRampDown: "15s" } },
  thresholds: {
    http_req_failed: ["rate<0.001"],
    http_req_duration: ["p(95)<300"],
    "http_req_duration{name:cart_view}": ["p(95)<300"],
    "http_req_duration{name:cart_add}": ["p(95)<300"],
    "http_req_duration{name:cart_set}": ["p(95)<300"],
    checks: ["rate>0.999"],
  },
};

export function setup() {
  // Real catalogue variants plus the fixtures.
  return { variants: variantIds(null, 300).concat(variantIds("LOAD-CHK")) };
}

const pick = (a) => a[Math.floor(Math.random() * a.length)];

export default function ({ variants }) {
  const view = http.get(`${BASE}/api/cart`, { tags: { name: "cart_view" } });
  check(view, { "cart 200": (r) => r.status === 200 });
  sleep(1 + Math.random() * 2);

  const added = json(addToCart(pick(variants), 1 + Math.floor(Math.random() * 2)));
  sleep(1 + Math.random() * 2);

  const lines = added && added.items ? added.items : [];
  if (lines.length > 0) {
    const line = pick(lines);
    const remove = lines.length > 4 || Math.random() < 0.2;
    const res = post("/api/cart/items", { variantId: line.variant_id, qty: remove ? 0 : Math.min(line.qty + 1, 5), mode: "set" }, { name: "cart_set" });
    check(res, { "update cart 200": (r) => r.status === 200 });
  }
  sleep(1 + Math.random() * 2);
}
