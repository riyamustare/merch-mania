# Architecture decisions & trade-offs

Running log. Each entry: decision, why, and what it costs.

## Phase 1: Foundation

### D1. Authorisation = JWT claim ∧ aal2 ∧ live staff row
`private.has_permission(p)` checks that the permission is in the JWT `permissions` claim (added by the
Custom Access Token hook), that the session is `aal2` (TOTP passed), **and** that the user still has an
active `staff_members` row.
- *Why:* claims alone would keep a deactivated employee's access until token expiry (up to 1h).
- *Cost:* one primary-key lookup per statement (InitPlan, not per row). Measured overhead below 0.5ms.
- *Effect:* MFA is enforced in the database, not only in the admin UI. A staff member who is aal1
  sees nothing staff-only.

### D2. Admin writes use the staff member's JWT, not the service role
Admin server actions call Supabase as the signed-in staff user, so RLS and permission checks apply and
audit triggers record the real actor. The service role is reserved for the Auth admin API (ban, force
logout, invites), background jobs and webhooks. Service-role callers pass `x-actor-id` so audit
entries still name the human. The header is ignored for every other role, so users can't forge an actor.

### D3. Internal customer data lives in `customer_internal`, not `profiles`
The spec lists `tags` and `notes` on `profiles`, but customers can read their own profile row, and
Postgres RLS is row-level, not column-level. Moving staff-only fields to `customer_internal`
(1:1, staff-only RLS) guarantees customers never see "fraud check" notes. Likewise,
`account_delivery_settings` is staff-read-only; customers get their *effective* delivery options
through an RPC in phase 4.

### D4. Customers can only edit `full_name` and `preferred_delivery_method_id` on their profile
Enforced by a `BEFORE UPDATE` trigger (`private.guard_profile_update`). Email and phone are mirrored
from `auth.users` and change only through Supabase Auth, so they are always verified.

### D5. Blocking a customer is enforced at token issuance
The Custom Access Token hook refuses tokens for `profiles.status = 'blocked'`, which blocks both login
and refresh (at most one access-token lifetime of residual access). Phase 5's "block" action will also
revoke sessions through the Auth admin API, so the cut-off is immediate.

### D6. Staff SSO can't become a shopper back door
Storefront and admin share one Supabase project, so enabling Google/Azure for staff would also let
anyone create an account through that provider. The Before User Created hook only allows SSO signups
from domains listed in `auth_settings.staff_sso_domains`.

### D7. Owner-only permissions
`staff.manage`, `settings.auth`, `settings.payments` and `customers.gdpr` are Owner-only. The Admin
role has every other permission. This is a judgement call; roles and permissions are data
(`role_permissions`), so you can change it without a migration.

### D8. Raw stock numbers are staff-only
Shoppers never read `inventory_levels`. Availability is exposed through a purpose-built RPC/endpoint
(phase 3/4), which also keeps it cache-friendly.

### D9. Money as integer cents; percentages as basis points
No floats anywhere in money paths. Order totals are snapshotted on the order, along with item titles,
prices, the delivery method and the address.

### D10. Deny-by-default grants on top of RLS
`anon` has no INSERT/UPDATE/DELETE grants on any table (guest flows go through security definer RPCs).
Nobody but the owner can TRUNCATE (TRUNCATE bypasses RLS). `audit_log` UPDATE/DELETE are revoked even
for `service_role`, and a trigger also blocks them.

### D11. Partitions in the `private` schema
Monthly partitions of `order_events` and `audit_log` live in `private`, so they're never exposed through
the Data API. Supabase advisors still list them as INFO `rls_enabled_no_policy`. That's intentional:
direct partition access is deny-all, and reads go through the parent table's RLS.

### D12. Inventory backstop constraint
Besides the conditional `UPDATE … WHERE on_hand - reserved >= qty` used by `place_order` (phase 4),
`inventory_levels` has `CHECK (reserved <= on_hand)`, so an oversell is impossible even if application
code has a bug. Trade-off: recording a stock loss below the reserved quantity requires releasing
reservations first.

### D13. TypeScript 6.0, not 7.0
TypeScript 7 (native) is out, but typescript-eslint supports `<6.1`. We'll move once typed linting
supports 7.

### Environment notes
- Local dev pulls Supabase images from Docker Hub when GHCR/ECR are unreachable
  (`SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io`).
- `config.jsonc` holds placeholder Twilio values so local phone OTP works with the `test_otp` numbers.
  Production SMS credentials are configured in the hosted project, never in the repo.

## Phase 2: Authentication

### D14. Which login channel a token came from
The access-token hook only sees `authentication_method`. Observed against GoTrue: `password` means email +
password, except a brand-new phone sign-up's first token (also `password`, with no email). `otp` covers
both SMS and email magic links. `private.login_channel()` maps these to `email` / `phone`, and magic links
are neutralised with an email template that contains no link or code, so `otp` always means phone.
Phone + password (not offered in our UI) counts as the email channel.

### D15. Turning a method off refuses new sign-ins; it doesn't kill sessions
The hook refuses tokens for a disabled method at sign-in. Refresh tokens keep working, so customers who
are already signed in aren't thrown out mid-checkout. To cut someone off immediately, block the customer
(D5), which also applies on refresh.

### D16. `auth_settings` is written only through an RPC
`admin_update_auth_settings()` checks `settings.auth`, computes the lock-out impact, requires the typed
confirmation when customers would be locked out, and writes the audit entry in the same transaction.
There is no UPDATE policy on the table, so nothing can skip those steps.

### D17. Three enforcement layers, one source of truth
The database row is the truth. The storefront UI reads it through a 60s Redis cache that the save
invalidates; server actions re-check it; the auth hooks enforce it inside Supabase Auth even if someone
calls the Auth API directly. The Management API sync (hosted only) is belt and braces. When it isn't
configured, it is skipped and logged, and the hooks still enforce everything.

### D18. Rate limits fail open
Limits are per IP and per hashed identifier (we never store raw emails/phones in Redis), e.g. password
sign-in 20 per IP / 5 per account per 15 minutes. If Redis is down we allow the request and log it, rather
than lock every customer out. Supabase Auth's own rate limits still apply. In production a missing
Redis *configuration* throws instead of failing open (override: `ALLOW_MISSING_REDIS`), so a
misconfigured deploy is noticed.

### D19. Staff: TOTP always, idle timeout by cookie
Every admin page and every permission check requires `aal2`. SSO (Google / Azure) is optional and still
needs TOTP afterwards. The 30-minute idle timeout uses a plain `admin_last_seen` cookie checked in
`proxy.ts`. It isn't signed, because forging it only keeps alive a session the holder already has, which they
could do anyway by making a request every few minutes. `requirePermission(…, { fresh: true })` re-reads the staff row for sensitive
actions, so a deactivated member is refused immediately instead of when their token expires.

### D20. Separate cookie names per app
`sb-store-auth-token` and `sb-admin-auth-token`. Browsers share cookies across ports on one host, so
locally (and on any shared parent domain) the two apps would otherwise overwrite each other's session.

### D21. Public origin comes from config, not the request
Auth email links and post-confirmation redirects use `SITE_URL` (storefront) / `ADMIN_URL` (admin).
`request.url` in a Next route handler can report a different host than the browser used, and a redirect
there silently drops the new session cookie.

### Environment notes (Phase 2)
- Local `auth.sms.max_frequency` / `auth.email.max_frequency` are 1s and auth rate limits are raised, so
  tests can resend quickly. Hosted values should stay at Supabase defaults or stricter.
- Admin forms with controlled checkboxes submit through `onSubmit` + `startTransition` instead of
  `<form action>`. React 19 resets a form after its action, which left the checkboxes showing stale values.

## Phase 3: Catalog and storefront browsing

### D22. Every browse page is a cached page; tags say when it changes
The storefront uses Next Cache Components. Catalogue data is read in `'use cache'` functions tagged
`catalog`, `categories`, `home`, `search`, `settings`, `product:<id>` and `category:<id>`. Home,
category, product, filtered category and search pages are all ISR pages, generated on first visit and
served with `s-maxage` so the CDN keeps them too. `cacheLife` is a safety net only (`catalog`: 1h
revalidate, `search`: 5 min). Freshness comes from tag revalidation (D24).

### D23. Filtered views and searches are keyed by their canonical query string
`/c/<slug>?size=M&brand=Acme` and `/search?q=…` keep their public URLs. `proxy.ts` parses the params
(`parseCatalogParams`: sorted, deduped, invalid values dropped) and rewrites to
`/c/<slug>/f/<canonical-qs>` or `/search/r/<canonical-qs>`. Param order, blank form fields and `utm_*`
therefore share one cache entry, and junk-only URLs get the default page. The routes 404 unless the key is
already canonical, so they can't be used to mint aliases. Before this change these views were rendered per
request and marked `no-store`, and a single Node instance saturated at about 150 req/s in the load test.

Two consequences:
- Pagination, sort and "Clear" use plain `<a>` links. The client router doesn't know about the rewrite
  and would reuse the static page.
- Search rate limiting moved into `proxy.ts` (429 + `Retry-After`), because a cached page can't count
  requests. Repeats served by the CDN never reach the limiter, which is fine: they cost nothing.

### D24. Revalidation: statement triggers → pgmq → edge worker → `/api/revalidate`
Statement-level triggers on products, variants, images, product categories, categories, content and
inventory compute the affected tags and enqueue them in pgmq (`storefront_revalidate`). Bulk changes of
more than 200 products collapse to `catalog`. pg_cron checks every 5 seconds and, only when messages are
visible, calls the `revalidate-worker` edge function through `pg_net`. The worker dedupes the tags into
one call to `/api/revalidate` (Bearer `REVALIDATE_SECRET`), then acks. On failure it retries with
exponential backoff (10s … 10 min); after 8 attempts the message is archived (the dead-letter queue).
Measured end to end locally: about 5 seconds from commit to fresh page.
- Hosted projects need two Vault secrets: `functions_url` and `worker_secret` (the same value as the
  function's `WORKER_SECRET`). Without them `invoke_worker` is a no-op, and messages wait in the queue.
- The worker uses plain `fetch` to PostgREST, not supabase-js. It has no npm imports, so it boots
  anywhere, including networks that block the npm CDN.
- Admin saves (Phase 5) can also call `revalidateStorefront()` directly for instant feedback. The queue
  remains the guarantee.

### D25. Stock on listings is a flag, live numbers come from an endpoint
Raw inventory stays staff-only (D8). `product_stock.in_stock` is a public boolean, maintained by
triggers on inventory and variants. It is only rewritten (and only revalidates pages) when it flips, so
ordinary stock movements don't churn the cache. The product page's exact price and "only 3 left" come
from `/api/products/<id>/availability` (`s-maxage=5`), so cached HTML never shows stale stock.

### D26. Search: full-text first, fuzzy only as a fallback
`websearch_to_tsquery` over a weighted tsvector handles normal searches precisely. Only when it finds
nothing do we fall back to trigram `word_similarity`, and the page says "showing close matches".
Trigram-OR on every query returned hundreds of loose matches for "leather jacket".

### D27. Offset pagination, capped
Listings use offset pagination with a cap of 48 per page and 200 pages (offset ≤ 10,000). Shoppers rarely go
past page 5, and page links are cacheable URLs. Keyset pagination would complicate sorting by price
and relevance for no visible gain at this catalogue size.

### D28. Soft 404s for unknown slugs
With partial prerendering, `notFound()` inside an on-demand page responds 200 with
`<meta name="robots" content="noindex">` the first time, and 404 once the result is cached. Search
engines treat it as a 404. Unknown product pages are cached for minutes, not hours, so a product published
later appears quickly.

### D29. On-demand pages are cached in memory, not on disk; multi-instance needs a shared cache
`experimental.isrFlushToDisk: false` with a 256 MB LRU (`cacheMaxMemorySize`). Search keys are
unbounded, so disk entries would grow forever. Evicted pages are simply re-rendered. Each instance has
its own cache, so a revalidation call only reaches one instance. When self-hosting more than one
instance, configure a shared `cacheHandler` (e.g. Redis) before going live. Managed platforms
(Vercel) handle this already.

### D30. The browse target is met with a CDN in front, which production requires
Load test results are in `tests/load/README.md`. One storefront process serves about 250 req/s of
cached pages (a single Node event loop), which is not 3,000 shoppers. The design relies on every browse
response being CDN-cacheable (D22, D23), on the live availability call's 5-second edge TTL, and on
horizontal instances for misses. The local run reproduces that with nginx in the CDN's role.

### Environment notes (Phase 3)
- Local image transformations are off (`config.jsonc`). The CLI's imgproxy image fails to start, so the
  image loader serves the original WebP. Set `NEXT_PUBLIC_SUPABASE_IMAGE_TRANSFORMS=true` where
  Supabase image transformations are available (hosted Pro plan).
- The storefront build prerenders catalogue pages, so `pnpm build` needs a running database. CI builds the
  storefront in the e2e job.
- `RATE_LIMIT_ALLOWLIST` (comma-separated IPs) exempts load generators from rate limits. Never set it to
  a range shoppers can come from.

## Phase 4: Cart, delivery and checkout

### D31. One quote function prices everything, and the browser's total is a claim, not an input
`private.compute_quote` is the only place a cart is priced. Both `checkout_quote` (what the page
shows) and `place_order` (what is charged) call it. The browser sends `expected_total_cents`. If the
recomputed total differs, because a price, stock, delivery fee or discount changed between the quote
and the click, the order is refused with `price_changed` and the new total, and nothing is written.
Shoppers are never charged a number they didn't see.

### D32. Error contract: SQLSTATE P0001, a stable code, JSON detail
Every refusal raises `P0001` with the code as the message (`out_of_stock`, `slot_full`,
`discount_unavailable`, `idempotency_conflict`, …) and JSON in DETAIL (for example the variant and the
available quantity). Route handlers map codes to HTTP statuses and the UI to friendly text. Anything
else is logged and becomes a generic 500. Refusals happen before any write, or roll the whole
transaction back.

### D33. Lock ordering in `place_order`
Locks are taken in a fixed order: the idempotency-key advisory lock, the cart row, the delivery slot
(a conditional `booked < capacity` update), discount rows sorted by id (with an advisory lock per
discount and customer for per-customer limits), and inventory rows last, sorted by variant and then
location. Every checkout takes the same order, so they cannot deadlock. Stock comes last because it is
the most contended row (a flash sale): it is held for the shortest time, from the reserve to the commit.

### D34. Overselling is prevented by row locks, not by checking first
The quote's stock check is advisory (it lets the page say "only 2 left"). The guarantee is the reserve
step: `select … for update` on the inventory rows, then `on_hand - reserved >= qty` re-checked under
the lock. A shortfall raises `out_of_stock` and rolls the order back. The flash-sale load test (1,000
buyers, 50 units) gives exactly 50 orders, checked in the database (`tests/load/fixtures/verify-flash-sale.sql`).

### D35. Idempotency: key per checkout, replay returns the original order
The checkout page creates one key per checkout. A retry (timeout, double click, back button) with the
same key returns the original order, marked `replayed`. That covers the same user, or the same guest
cart (`orders.checkout_token`). The same key from anyone else is `idempotency_conflict`. Refusals write
nothing, so a corrected retry can reuse the key. Stripe PaymentIntents use `order-<id>` as Stripe's
idempotency key, so reloading the pay page never creates a second charge.

### D36. Payments: webhooks are stored, queued and applied asynchronously
The webhook function only verifies the signature (HMAC-SHA256, 5-minute tolerance, several secrets
during rotation) and inserts into `webhook_events`. The unique `(provider, event_id)` makes Stripe's
redeliveries no-ops. pg_cron applies queued events every 5 seconds, each in its own subtransaction, with
exponential backoff and a dead-letter archive after 8 attempts. Applying is idempotent and
order-independent: a late `payment_failed` never undoes `paid`, and an event for a PaymentIntent not
yet attached is retried, not dropped. The amount and currency must match the order, or the event is
flagged (`payment.mismatch`) instead of marking it paid.

### D37. Expired card orders release stock; late payments are flagged for refund
Card orders reserve stock for `reservation_ttl_minutes` (default 15). pg_cron cancels unpaid orders
after that and releases their stock, slot and discount usage. If the payment then arrives, the order
stays cancelled (the stock may be sold), the payment is recorded as paid, and a
`payment.received_after_cancellation` event flags it for a refund (admin refunds are Phase 5). COD
orders reserve indefinitely: they are confirmed immediately and fulfilled or cancelled by staff.

### D38. Discount rules
- The customer group's price (`default_discount_percent`) is applied to the unit price, not as a
  discount line, so it shows as the price.
- Among non-stackable discounts the largest wins. Stackable ones apply in turn to what is left of each
  line. Free shipping always combines.
- The free-over threshold of a delivery method uses the subtotal after discounts.
- Discount amounts are allocated to lines by largest remainder (exact cents, ties to the earliest
  line). Lines are ordered by variant id, in SQL and in `packages/core`, so both give the same cents.
- Guest per-customer limits key on the email or phone given at checkout.

### D39. Order numbers have gaps
Order numbers come from a sequence, so a rolled-back checkout (sold out, price changed) consumes a
number. Gapless numbering would serialise every checkout on one counter row. Accountants who need
gapless invoice numbers get them from invoices (a later phase), not orders.

### D40. Guests: cart cookie and order link are capabilities
A guest cart is identified by a random `cart_token` in an httpOnly cookie, merged into the account cart
on sign-in. A guest's order is visible at `/orders/<id>?t=<access_token>` (random UUID, compared in
SQL). The header badge reads a separate non-sensitive `cart_count` cookie, so catalogue pages stay
fully cacheable.

### D41. Stripe locally: stripe-mock, and the limit of what it proves
`api.stripe.com` and `js.stripe.com` aren't reachable from this build environment. The server talks to
Stripe's official `stripe-mock` (real request validation, no state), and e2e tests complete card
payments by sending correctly signed webhooks. Not covered locally: the browser Payment Element and 3-D
Secure. Before going live, run one card checkout with real Stripe test keys and `stripe listen`.

### D42. Pickup is zoned like any other method
Pickup is offered only where an admin attached it to a delivery zone (the seed: Bay Area). A
customer restricted to Pickup with an address elsewhere sees no methods, and the checkout says so.
To offer pickup everywhere, attach it to a country-level zone.

### D43. Checkout load: the target is a burst of orders, not a burst of whole sessions
`checkout.js` prepares one guest cart per order before the burst, untimed. In a real spike, shoppers
built their carts and saw their quotes earlier; what spikes is "Place order". On the 4-CPU test
machine, which runs everything including k6, that meets the target with a wide margin. The harsher
`MODE=full` shape (add to cart, two quotes and place, all at once) saturates that machine at 100/s and
passes at 50/s. Results are in `tests/load/README.md`.

### Environment notes (Phase 4)
- The CDN must bypass its cache for per-shopper routes (`/api/cart`, `/api/checkout/*`,
  `/api/orders/*`, `/cart`, `/checkout`, `/orders`, `/account`). Responses are `no-store`, but
  miss-collapsing still queued every shopper's `GET /api/cart` behind one request in the first load run.
- Hosted: set `STRIPE_WEBHOOK_SECRET` with `supabase secrets set`, point a Stripe webhook endpoint at
  `/functions/v1/stripe-webhook` (events `payment_intent.succeeded`, `.payment_failed`, `.canceled`),
  and set `STRIPE_SECRET_KEY` and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` on the storefront.

## Phase 5: Admin core

### D44. Admin lists: one database function per list, keyset cursor, virtualized table
Each list is a single `admin_*_list(filters, cursor, limit)` call. It builds its `WHERE` from validated
filters, with values always passed as parameters and never concatenated. It pages by `(placed_at, id)`
(orders), `(created_at, id)` (customers, products, audit) or `sku` (inventory) and fetches `limit + 1`
rows to know whether there's more. The cursor is opaque to the browser (base64url JSON). The order list
search interprets the query:
- an order number (with or without the `ORD-` prefix or `#`) is an exact match;
- an email is an exact match on the indexed lower-cased email;
- a phone number is normalised;
- anything else is a name or email substring on profiles (trigram indexes).

Guest orders are therefore not found by name, only by email, phone or number. 30 staff on 50k orders:
list p95 35 ms (target 400 ms).

### D45. Refunds are two steps, and idempotent at both
`admin_refund_create` records the refund, bumps `refunded_cents` under the order's row lock (no two
refunds can exceed what was paid) and returns. The server action then calls Stripe with idempotency
key `refund-<refund id>` and calls `admin_refund_finalize` with the result. If Stripe is unreachable,
the refund stays `pending`, keeps its amount reserved against the order, and can be retried; a retry
reuses the same Stripe idempotency key, so it can't refund twice. A failed refund gives the amount
back. The form's own idempotency key makes a double-submit return the same refund.

### D46. Delivery edits don't re-price the order
Staff can change an order's address or delivery method until fulfilment starts (`unfulfilled` or
`packed`), the same rule as `packages/core` `isEditable`. The order total isn't recalculated: the
customer paid the quoted amount, and any difference is settled by a refund or a new order. Staff may
pick a method outside the customer's account restriction (a deliberate override, audit-logged).

### D47. Phone orders reuse `place_order`
`place_order`'s body moved into `private.place_order_core(uid, cart, actor, channel, …)`. The public
function is now a thin wrapper with the same signature and grants. `admin_create_order` builds a
temporary cart for the customer and calls the same core. Same quote, stock, slot and discount guards
as the storefront. The order event records the staff member as actor and channel `admin`.

### D48. Dashboard from materialized views, refreshed every 5 minutes
Today's sales, orders, AOV, pending queues and low-stock counts come from three materialized views
refreshed `CONCURRENTLY` by pg_cron, so the dashboard never scans 50k orders while staff wait (4–7 ms).
Figures can be up to 5 minutes old, and the page says when they were refreshed. *Conversion* is today's
orders divided by carts touched today. That is an approximation: real conversion needs session analytics
the platform doesn't collect.

### D49. Invoices and packing slips are print-optimised HTML, not generated PDFs
`/print/orders/<id>/invoice` and `/packing-slip` are plain pages with print CSS; *Print / Save as PDF*
uses the browser. No PDF library or headless Chrome in the server, and the documents use the same data
and permissions as the order page. Batch PDF generation (for example nightly invoice archives) belongs
to Phase 6 jobs.

### D50. Bulk limits now, background jobs later
Bulk order status updates take at most 500 orders per call and report skipped orders with a reason
(for example "not allowed from shipped"). Bulk delivery settings take at most 5,000 customers per call
and write one summary audit entry. Larger jobs, CSV import/export and bulk product edits are Phase 6
background jobs with progress.

### D51. The live order feed uses the browser Realtime client
The feed subscribes to `orders` inserts with the staff member's JWT. RLS on `orders` decides delivery,
so staff without `orders.read` receive nothing. The browser client reads the admin session cookie and
doesn't refresh tokens itself (`autoRefreshToken: false`); the server proxy keeps the session fresh,
and the feed re-reads the token every 4 minutes.

### D52. Catalog writes are direct table writes under RLS, not functions
Products, variants, categories and images are plain rows with RLS (`catalog.write`). Status and
`publish_at` changes are guarded by a trigger requiring `catalog.publish`, so a catalog writer can't
publish through any path. The row audit trigger records before/after, and the revalidation triggers
queue storefront cache tags. Uploads use a signed Storage URL, so the bytes never pass through the
admin server. A product's save and its category links are two statements, not one transaction; a
failure between them leaves the old categories, and saving again fixes it.

### D53. Inventory: adjustments only, never direct edits
Stock changes go through `admin_adjust_stock` (add/remove units, or set a counted amount). It requires
a reason code and note, refuses to go below what's reserved for open orders, and records an adjustment
row with its author plus an audit entry. The low/out-of-stock filter aggregates every variant's levels
(about 130 ms on 12.5k variants). That is fine for an admin list; a stored `available` column would
make it O(page) if the catalogue grows tenfold.

### D54. Audit viewer diff
Before/after are full row snapshots. The viewer shows only the changed fields (`@ecom/core`
`jsonDiff`: structural comparison, ignores `updated_at` and generated columns). Filters: who, record
type, record id, action, date range, all keyset-paged. Actions written by functions are named
`entity.verb` (`order.cancel`, `inventory.adjust`); row-trigger actions are `insert` / `update` /
`delete` on the table name.

### Environment notes (Phase 5)
- Admin needs `STRIPE_SECRET_KEY` (refunds, cancelling unpaid card payments) and `STOREFRONT_URL` (pay
  links, "view in store"). Locally, `STRIPE_API_BASE` points at stripe-mock.
- The `orders` table is added to the `supabase_realtime` publication by the migration. On hosted
  projects, check that Realtime is enabled for the project.
- Staff need `catalog.read` to list objects in `product-images` (a new Storage select policy). Public
  image delivery is unchanged.

## Payment gateways

### D55. Stripe or Razorpay: one active gateway, chosen in settings; every order keeps its own
- `store_settings.card_provider` (`stripe` | `razorpay`) decides which gateway the quote offers, and
  `place_order` / `admin_create_order` only accept what the quote offers, so it is the single switch.
  `card_enabled` (renamed from `stripe_enabled`) turns online payment off altogether.
- Orders and payments record their gateway (`orders.payment_provider`, `payments.provider`). Refunds,
  cancellations and the pay page always use the order's gateway, never the current setting, so
  switching gateways never strands an order.
- Changing the payment columns needs `settings.payments` (Owner), enforced by a trigger as well as by
  `admin_update_payment_settings`, because the row is otherwise editable with `settings.store`.
- Razorpay has no idempotency keys. The pay page reuses the Razorpay order already attached to our
  order, and a concurrent second one loses to "first attach wins". Refunds carry our refund id in
  `notes` and the client looks for it (reading every page of the payment's refunds) before creating
  another, so a retry never pays out twice. Two calls at the same moment could both miss it, so the
  admin server first claims the refund (`admin_refund_claim`, a two-minute lease in
  `private.refund_claims`); a second caller is told the refund is already being processed.
- `payments.provider_ref` is the Razorpay order (`order_…`), known before payment, like a Stripe
  PaymentIntent. The captured payment (`pay_…`) is kept in `payments.raw`; refunds look it up from the
  order.
- The Razorpay webhook signature (HMAC-SHA256 of the raw body) has no timestamp. Replays are harmless:
  events are stored once per `X-Razorpay-Event-Id` and applying them is idempotent. Amount and currency
  must match the order, as for Stripe.
- The server talks to Razorpay over plain REST (no SDK), so tests inject `fetch` or use our mock
  (`packages/server/src/test/razorpay-mock.ts`, also in `infra/docker-compose.dev.yml`). Like stripe-mock
  (D41), it proves our requests and flows, not Razorpay's own: `checkout.razorpay.com` isn't reachable
  from this build environment, so the Razorpay payment window and UPI/3-D Secure are not covered locally.
  Before going live, pay once with real Razorpay test keys and check that the webhook arrives.

