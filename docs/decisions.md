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
