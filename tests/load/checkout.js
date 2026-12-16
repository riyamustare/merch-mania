// Checkout scenario (spec §10): a burst of 100 orders/second; place_order
// p95 < 800ms, zero oversells, zero duplicate orders.
//
//   psql "$DATABASE_URL" -f tests/load/fixtures/checkout.sql
//   k6 run -e BASE_URL=https://staging.example.com tests/load/checkout.js
//
// MODE=burst (default): setup() fills one guest cart per order beforehand
// (untimed), because in a real burst shoppers built their carts and saw
// their quotes earlier. The burst itself is place_order at RATE/s, each from a
// different cart, half COD and half card. Fixture items have 100,000 units.
//
// MODE=full: every iteration also adds to cart and fetches the quote at the
// same moment (4 requests per order): a harsher, less realistic shape.
//
// One order in ten is retried with the same idempotency key, as a browser does
// after a timeout or double click: it must return the same order, marked
// replayed, and never a second order.
import { check } from "k6";
import exec from "k6/execution";
import { Counter } from "k6/metrics";
import {
  addToCart, json, newGuest, placeOrder, placeWithToken, prepareCarts, quoteCart, quoteFor, uuidv4, variantIds,
} from "./lib/shop.js";

const ordersPlaced = new Counter("orders_placed");
const duplicateOrders = new Counter("duplicate_orders");
const checkoutFailures = new Counter("checkout_failures");

const MODE = __ENV.MODE || "burst";
const RATE = Number(__ENV.RATE || 100);
const SECONDS = Number(__ENV.SECONDS || 30);

export const options = {
  setupTimeout: "10m",
  scenarios: {
    checkout: {
      executor: "constant-arrival-rate",
      rate: RATE,
      timeUnit: "1s",
      duration: `${SECONDS}s`,
      preAllocatedVUs: Number(__ENV.VUS || 200),
      maxVUs: Number(__ENV.MAX_VUS || 600),
    },
  },
  thresholds: {
    "http_req_duration{name:place_order}": ["p(95)<800"],
    duplicate_orders: ["count==0"],
    checkout_failures: ["count==0"],
    // Every scheduled order was attempted (k6 drops iterations when VUs run out).
    dropped_iterations: ["count==0"],
    "http_req_failed{name:place_order}": ["rate<0.001"],
  },
};

export function setup() {
  const variants = variantIds("LOAD-CHK");
  if (MODE !== "burst") return { variants };
  // A few spare carts: k6 may start slightly more iterations than rate × duration.
  const tokens = prepareCarts(RATE * SECONDS + 50, variants);
  // Fixture items share price and weight, so every cart has the same quote.
  const quote = quoteCart(tokens[tokens.length - 1]);
  if (!quote || !quote.delivery_method_id) throw new Error("setup quote failed");
  return { variants, tokens, quote };
}

function prepared(data) {
  const token = data.tokens[exec.scenario.iterationInTest];
  if (!token) return null;
  return { quote: data.quote, place: (key, provider) => placeWithToken(token, data.quote, key, provider) };
}

function fresh(data) {
  newGuest();
  addToCart(data.variants[Math.floor(Math.random() * data.variants.length)]);
  const { quote } = quoteFor("standard");
  if (!quote || !quote.delivery_method_id) return null;
  return { quote, place: (key, provider) => placeOrder(quote, key, provider) };
}

export default function (data) {
  const flow = MODE === "burst" ? prepared(data) : fresh(data);
  if (!flow) {
    checkoutFailures.add(1);
    return;
  }
  const key = uuidv4();
  const provider = Math.random() < 0.5 ? "cod" : "stripe";
  const res = flow.place(key, provider);
  const order = json(res);
  if (!check(res, { "order placed (201)": (r) => r.status === 201 }) || !order) {
    checkoutFailures.add(1);
    console.warn(`place failed: ${res.status} ${String(res.body).slice(0, 200)}`);
    return;
  }
  ordersPlaced.add(1);

  if (Math.random() < 0.1) {
    const retry = flow.place(key, provider);
    const again = json(retry);
    const same = retry.status === 200 && again && again.replayed === true && again.order_id === order.order_id;
    check(retry, { "retry returns the same order": () => same });
    if (!same) duplicateOrders.add(1);
  }
}
