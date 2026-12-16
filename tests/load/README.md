# Load tests (k6)

Scenarios from the spec (section 10) are added per phase:

| Scenario | Phase | Script |
|---|---|---|
| Browse (home, category, product, search), 1k → 3k VUs | 3 | `browse.js` |
| Add/update cart, 300 VUs | 4 | `cart.js` |
| Checkout burst, 100 orders/s; flash sale (50 units, 1,000 buyers) | 4 | `checkout.js`, `flash-sale.js` |
| Admin order list with filters, 30 staff | 5 | `admin-orders.js` |
| Admin bulk update 5,000 products | 6 | `admin-bulk.js` |

Run against staging seeded with `supabase/seed.sql`, never production. Add the load generator's IP
to the target's `RATE_LIMIT_ALLOWLIST`, or searches, cart writes and orders are (correctly) rate limited.

## Browse (`browse.js`)

Each virtual user is a shopper session:
1. home
2. a category, filtered or sorted 30% of the time
3. a product (80% from a hot set of 300) plus the live availability call the page makes
4. 40% of the time, a search with two type-ahead suggestion calls

Think time between pages is 1–5 s. Static assets (JS, CSS, images) are served by the CDN and not
fetched. Checks require real content on every page (product cards, a result count, JSON-LD), so an
error page served with a 200 still counts as a failure.

Targets: p95 < 300 ms for every page type and overall; errors < 0.1%; checks > 99.9%.

```bash
k6 run -e BASE_URL=https://staging.example.com tests/load/browse.js
```

`-e PROFILE=` chooses the load shape:

| Profile | Load |
|---|---|
| `full` (default) | 1 min → 1,000 VUs, hold 2 min, 1 min → 3,000, hold 2 min |
| `baseline` | the 1,000-VU stage only |
| `smoke` | 50 VUs for 1 min |

Without a local k6:

```bash
docker run --rm --network host -v $PWD/tests/load:/scripts grafana/k6 run /scripts/browse.js
```

### Running it locally

Production serves the storefront through a CDN that honours the origin's `Cache-Control`.
`cdn/nginx.conf` plays that role locally: it caches by URL, collapses concurrent misses and serves
stale while it refreshes. Behind it run two storefront instances (`pnpm build` first):

```bash
RATE_LIMIT_ALLOWLIST=127.0.0.1 pnpm --filter @ecom/storefront exec next start --port 3000
```

```bash
RATE_LIMIT_ALLOWLIST=127.0.0.1 pnpm --filter @ecom/storefront exec next start --port 3002
```

```bash
docker run --rm --network host -v $PWD/tests/load/cdn/nginx.conf:/etc/nginx/nginx.conf:ro nginx:1.29-alpine
```

```bash
docker run --rm --network host -v $PWD/tests/load:/scripts grafana/k6 run -e BASE_URL=http://127.0.0.1:8080 /scripts/browse.js
```

### Results (local, 15 December 2026)

Everything ran on one 4-CPU / 15 GB machine: Supabase, the storefronts, nginx and k6 itself.
Seed: 5,000 products, 50 categories.

**`full` profile through the CDN stand-in, two instances, cold start.** Origins were restarted (empty
page cache) and the edge cache was empty, so every page was generated during the ramp. Result: **pass.**

| Page | p95 | p99 |
|---|---|---|
| Home | 3.2 ms | 11.5 ms |
| Category | 3.5 ms | 13.4 ms |
| Category, filtered | 5.7 ms | 64.8 ms |
| Product | 32.7 ms | 68.5 ms |
| Availability (live) | 2.9 ms | 12.0 ms |
| Search | 3.2 ms | 9.9 ms |
| Suggest | 3.0 ms | 11.5 ms |
| **All** | **4.6 ms** | **38.9 ms** |

Totals: 403,394 requests, 0 failed (0.00%), 100% of checks passed, about 980 req/s at 3,000 VUs.
A warm-cache run gave the same picture: p95 3.5 ms and 0 errors.

**A single origin with no CDN fails, by design.** One Next process tops out at about 250 req/s of
cached pages, because a single event loop is spent serialising roughly 110 KB of HTML per page. The
`full` profile needs about 1,700 req/s at 3,000 VUs.

| Run | p95 | Errors |
|---|---|---|
| Before filtered and search pages were cached (they rendered per request) | > 20 s | 18% |
| After | still over target | 11% |

Use these numbers for capacity planning (origin instances per expected miss rate), not as a
CDN-less target.

What to watch on staging:
- The edge hit ratio.
- Product-page p99. Most product pages are cold: 4,700 of the 5,000 products get the long-tail 20%
  of views.
- Origin CPU while a bulk catalogue change revalidates many tags at once.

## Cart, checkout and flash sale (`cart.js`, `checkout.js`, `flash-sale.js`)

These need fixture products. Load them once, and again before every flash-sale run (it resets the
flash SKU to exactly 50 units and cancels the previous run's orders):

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/load/fixtures/checkout.sql
```

It creates `LOAD-CHK-1` to `LOAD-CHK-20` (100,000 units each, so cart and checkout runs never sell out)
and `LOAD-FLASH` (50 units). Scripts look up variant ids through the public REST API (`SUPABASE_URL`,
`SUPABASE_ANON_KEY`). Every request sends an `Origin` header matching `BASE_URL`, as a browser does.

| Script | Shape | Pass criteria |
|---|---|---|
| `cart.js` | 300 VUs; each views the cart, adds an item, changes or removes a line, 1–3 s think time | p95 < 300 ms per request type, errors < 0.1% |
| `checkout.js` | 100 orders/s for 30 s (`RATE`, `SECONDS`) from carts prepared in `setup()`; half COD, half card; 10% retried with the same idempotency key | `place_order` p95 < 800 ms, 0 failures, 0 duplicate orders, 0 dropped iterations |
| `checkout.js -e MODE=full` | Each iteration also adds to cart and fetches two quotes at the same moment | Same |
| `flash-sale.js` | 1,000 carts with the same SKU (50 units); all 1,000 place an order at once | Exactly 50 orders; 950 clean `409 out_of_stock`; 0 other responses |

After the flash sale, check the database itself:

```bash
psql "$DATABASE_URL" -f tests/load/fixtures/verify-flash-sale.sql
```

Expect `orders = 50`, `units_sold = 50`, `reserved = on_hand = 50` and `oversold_rows = 0`.

### Results (local, 16 December 2026)

Same machine and setup as the browse run: two storefront instances behind `cdn/nginx.conf`, with
`RATE_LIMIT_ALLOWLIST=127.0.0.1`. Result: **all pass.**

| Run | Result |
|---|---|
| `cart.js`, 300 VUs | p95: view 9.8 ms, add 13.0 ms, update 12.7 ms. 21,740 requests, 0 errors |
| `checkout.js`, 100 orders/s × 30 s | 3,001 orders, `place_order` p95 21.7 ms (max 68 ms). 314 retries all returned the original order: 0 duplicates, 0 failures |
| `checkout.js MODE=full`, 50 orders/s | 1,500 orders, `place_order` p95 19.4 ms, 0 failures |
| `flash-sale.js` (3 runs) | Exactly 50 orders and 950 sold out every run. Database check: 50 units sold, 0 oversold rows. All 1,000 requests answered within 3.6 s (median 2.1 s) |

Notes:
- **`MODE=full` at 100 orders/s does not pass on this machine.** That is about 450 requests/s of
  uncached API calls, plus k6 with 600 VUs, on 4 shared CPUs. Database time per request rose from about
  2 ms to about 20 ms (CPU contention, not locks), and `place_order` p95 reached 5 s. On staging, size
  the storefront and database for the expected session rate, not just the order rate.
- **Flash-sale latency is queueing, not locking.** 1,000 requests arrive in the same instant at two Node
  processes and PostgREST's local connection pool. Sold-out requests fail in the quote, before
  touching the inventory row lock. The spec's criterion for this test is correctness; watch the
  connection pool size (Supavisor) on staging.
- **The first cart run failed** (`GET /api/cart` p95 1.5 s) because the CDN stand-in applied its
  miss-collapsing lock to `/api/cart`, a single URL for every shopper. Per-shopper routes now bypass the
  cache entirely; the production CDN needs the same rule.
