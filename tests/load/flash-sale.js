// Flash sale (spec §10): 1,000 shoppers try to buy the same SKU, which has 50
// units. Exactly 50 orders must succeed; everyone else gets a clean "sold out"
// (409 out_of_stock), never an error and never an oversell.
//
//   psql "$DATABASE_URL" -f tests/load/fixtures/checkout.sql          # resets LOAD-FLASH to 50 units
//   k6 run -e BASE_URL=https://staging.example.com tests/load/flash-sale.js
//   psql "$DATABASE_URL" -f tests/load/fixtures/verify-flash-sale.sql # orders=50, units_sold=50, oversold_rows=0
//
// setup() puts the item in 1,000 guest carts (the sale page was open, the item
// in the cart). Then all 1,000 VUs press "Place order" at the same moment
// (shared-iterations, one iteration each): the sharpest possible race on one
// inventory row.
import { check } from "k6";
import exec from "k6/execution";
import http from "k6/http";
import { Counter } from "k6/metrics";
import { json, placeWithToken, prepareCarts, quoteCart, uuidv4, variantIds } from "./lib/shop.js";

const STOCK = Number(__ENV.STOCK || 50);
const SHOPPERS = Number(__ENV.SHOPPERS || 1000);

const ordersPlaced = new Counter("orders_placed");
const soldOut = new Counter("sold_out");
const unexpected = new Counter("unexpected_responses");

export const options = {
  setupTimeout: "5m",
  scenarios: {
    flash: { executor: "shared-iterations", vus: SHOPPERS, iterations: SHOPPERS, maxDuration: "3m" },
  },
  thresholds: {
    orders_placed: [`count>=${STOCK}`, `count<=${STOCK}`],
    sold_out: [`count>=${SHOPPERS - STOCK}`],
    unexpected_responses: ["count==0"],
  },
};

// 409 sold out is a correct answer here, not a failed request.
http.setResponseCallback(http.expectedStatuses(200, 201, 409));

export function setup() {
  const variant = variantIds("LOAD-FLASH")[0];
  const tokens = prepareCarts(SHOPPERS, [variant]);
  // Quote while stock is still there: what every shopper saw on the checkout page.
  const quote = quoteCart(tokens[0]);
  if (!quote || !quote.delivery_method_id || quote.problems.length > 0) throw new Error(`setup quote failed: ${JSON.stringify(quote)}`);
  return { tokens, quote };
}

export default function ({ tokens, quote }) {
  const token = tokens[exec.scenario.iterationInTest];
  const res = placeWithToken(token, quote, uuidv4(), "cod");
  const body = json(res);
  if (res.status === 201) ordersPlaced.add(1);
  else if (res.status === 409 && body && body.error === "out_of_stock") soldOut.add(1);
  else {
    unexpected.add(1);
    console.warn(`unexpected: ${res.status} ${String(res.body).slice(0, 200)}`);
  }
  check(res, { "placed or cleanly sold out": (r) => r.status === 201 || (r.status === 409 && body && body.error === "out_of_stock") });
}
