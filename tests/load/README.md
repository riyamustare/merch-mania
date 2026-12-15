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
to the target's `RATE_LIMIT_ALLOWLIST`, or searches are (correctly) rate limited.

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
