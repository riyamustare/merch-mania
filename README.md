# ecom

Ecommerce platform: a shopper **storefront** and a staff **admin** panel (two separate Next.js
deployments) sharing one Supabase backend. Built for 1,000 concurrent shoppers, load-tested for 3,000.

```
apps/storefront      Next.js shopper site (anon key + user JWT; RLS always applies)
apps/admin           Next.js admin (admin.<domain>; staff JWT with aal2; service role only server-side)
packages/core        Pure domain logic: money, order state machine, pricing, delivery, permissions, JSON diff
packages/db          Generated DB types + typed Supabase client factories
packages/validation  Zod schemas shared by client, server and DB-facing code
packages/ui          Shared shadcn-style components
packages/server      Server-only helpers: Upstash rate limits + cache, Supabase Management API sync
packages/config      TS / ESLint / Tailwind presets
supabase/migrations  Schema, RLS, functions, indexes (never edit the DB by hand)
supabase/tests       pgTAP: schema guarantees, RLS isolation, RBAC
supabase/seed.sql    5k products, 20k customers, 50k orders
tests/e2e            Playwright end-to-end tests (both apps + real Supabase Auth)
tests/load           k6 scenarios
```

See [`docs/decisions.md`](docs/decisions.md) for architecture decisions and trade-offs.

## Getting started

Requirements: Node 22+, pnpm 10, Docker, Supabase CLI.

```bash
pnpm install
```

```bash
supabase start
```

```bash
docker compose -f infra/docker-compose.dev.yml up -d
```

The compose file runs Redis behind an Upstash-compatible REST shim (http://127.0.0.1:8079, token
`local-upstash-token`), used for rate limits and the settings cache, and
[stripe-mock](https://github.com/stripe/stripe-mock) on http://127.0.0.1:12111 for Stripe payments
(`STRIPE_API_BASE`; leave it empty to use real Stripe test keys), and our Razorpay mock on
http://127.0.0.1:12112 (`RAZORPAY_API_BASE`; leave it empty to use real Razorpay test keys).

```bash
supabase db reset
```

`db reset` rebuilds everything from migrations and loads the seed (~35s). Put the keys printed by
`supabase status -o env` into `apps/*/.env.local` (see `.env.example`). Product images are uploaded
to Storage separately:

```bash
pnpm db:seed-images
```

The edge functions (cache revalidation worker, Stripe and Razorpay webhooks) read
`supabase/functions/.env`. Copy the example before `supabase start`; its `REVALIDATE_SECRET` must match
the storefront's, `STRIPE_WEBHOOK_SECRET` must be the signing secret of your Stripe webhook endpoint (or
of `stripe listen`), and `RAZORPAY_WEBHOOK_SECRET` the secret you set on your Razorpay webhook:

```bash
cp supabase/functions/.env.example supabase/functions/.env
```

Then:

```bash
pnpm dev
```

Storefront: http://127.0.0.1:3000 · Admin: http://127.0.0.1:3001 · Health: `/api/health` on both.
Use `127.0.0.1`, not `localhost`: auth email links and cookies are issued for the configured
`SITE_URL` / `ADMIN_URL`, and the two hostnames don't share cookies.

Dev logins (password `Password123!`): `owner@`, `admin@`, `catalog@`, `orders@`, `support@`,
`warehouse@`, `analyst@example.com` (staff), `customer1@` … `customer20000@example.com`.
Local SMS OTP test numbers: `+14155550100`, `+14155550101`, code `123456`. Emails (confirmation,
password reset) land in Mailpit at http://127.0.0.1:54324.

Staff sign-in always requires an authenticator app (TOTP). The first sign-in shows a QR code / secret to
enrol; after that, every sign-in asks for a code. Admin sessions end after 30 minutes of inactivity.

> If your network blocks GHCR/ECR image downloads, prefix Supabase CLI commands with
> `SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io` to pull the same images from Docker Hub.

## Checks

| Command | What it does |
|---|---|
| `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` | All packages via Turborepo |
| `supabase test db` | pgTAP: RLS on every table, FK index coverage, customer isolation, per-role RBAC, MFA + deactivation enforcement |
| `supabase db lint --level warning` | plpgsql static checks |
| `supabase db advisors --level warn` | Supabase security + performance advisors |
| `pnpm --filter @ecom/e2e e2e` | Playwright: shopper email/phone flows, admin auth toggles, role checks, catalogue browsing, search, cache revalidation, cart and checkout (COD, card via a signed webhook, a Pickup-only customer). Needs Supabase, the compose services and built apps (`pnpm build`); it starts both apps itself |
| k6 load tests | See [`tests/load/README.md`](tests/load/README.md) |
| `pnpm db:types` | Regenerate `packages/db/src/database.types.ts` (CI fails on drift) |

## Database conventions

- **RLS on every table**, enforced by `supabase/tests/database/00_schema.test.sql`. A new table without RLS,
  without a policy, or with an unindexed FK fails CI.
- Policies call helpers inside a scalar sub-select, `(select private.has_permission('orders.read'))`, so
  they run once per statement, not once per row.
- **Always add the owner filter explicitly** in app queries (`.eq('profile_id', userId)`) even though
  RLS restricts rows. Policies are `own OR staff`, and Postgres can't use the `profile_id` index from an
  `OR`. Measured on 50k orders: 25ms without the filter, 0.17ms with it.
- No `for all` policies: separate insert/update/delete policies keep SELECT to a single policy
  (Supabase advisor `multiple_permissive_policies`).
- `security definer` functions always `set search_path = ''` (enforced by test).
- Staff permissions: `private.has_permission(p)` requires the permission in the JWT claim **and** `aal2`
  (MFA) **and** an active `staff_members` row, so deactivation is immediate.
- `audit_log` and `order_events` are partitioned by month (partitions live in `private`, created ahead
  by pg_cron). `audit_log` is append-only, even for the service role.

## Authentication

- **Shoppers:** email + password and/or phone + SMS code. Both can be linked to one account from
  `/account`. Email sign-in is password-only (magic links are disabled by an empty template).
- **Admin → Authentication** turns each method (and new sign-ups per method) on or off. Each change is
  enforced in three places:
  1. the storefront UI (settings cached in Redis for 60s, invalidated on save),
  2. every storefront server action re-checks the settings,
  3. Supabase Auth itself: the `before_user_created` and `custom_access_token` hooks refuse sign-ups and
     sign-ins for a disabled method. On hosted projects the providers are also switched through the
     Management API when `SUPABASE_MANAGEMENT_TOKEN` and `SUPABASE_PROJECT_REF` are set.
- If a change would lock customers out (they have no other method), the admin sees how many and must type
  `DISABLE EMAIL` / `DISABLE PHONE`. "Grace mode" (sign-ups off, sign-in on) is the gentler option.
- Every change is written to the audit log.
- Rate limits (Upstash): per IP and per email/phone, e.g. 5 password attempts per 15 minutes per account.
  CAPTCHA (Cloudflare Turnstile) turns on when `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and Supabase's captcha
  setting are configured.

## Catalogue and caching

- **Pages:** home `/`, category `/c/<slug>` (filters, sort and pagination as query params), product
  `/p/<slug>`, search `/search?q=`, plus `sitemap.xml` and `robots.txt`. Product pages carry JSON-LD
  (`Product`, `BreadcrumbList`); filtered views and search are `noindex` with a canonical URL.
- **Everything a shopper browses is a cached page.** It is generated on first visit, kept in memory by
  Next and at the CDN (`s-maxage`), and refreshed by cache tag when the data changes. Filtered views and
  searches are cached per canonical query: `proxy.ts` rewrites them to `/c/<slug>/f/<key>` and
  `/search/r/<key>`. The live parts (exact price, "only 3 left") come from
  `/api/products/<id>/availability`, cached for 5 seconds at the edge.
- **Revalidation:** any change to products, variants, images, categories, content blocks or stock
  (when a product goes in or out of stock) queues the affected cache tags in the database. The
  `revalidate-worker` edge function (run by pg_cron every 5 seconds) sends them to
  `/api/revalidate`. Pages update within about 5 seconds of the commit, with retries and a dead-letter
  queue. Hosted projects need two Vault secrets, `functions_url` and `worker_secret`
  ([D24](docs/decisions.md)).
- **Search:** Postgres full-text search, with a typo-tolerant trigram fallback when nothing matches,
  and type-ahead suggestions from `/api/search/suggest`. 120 searches per minute per IP.
- **Images:** Supabase Storage bucket `product-images`, served through `next/image` with a custom loader.
  Set `NEXT_PUBLIC_SUPABASE_IMAGE_TRANSFORMS=true` to resize through Supabase image transformations (off
  locally).

## Cart, delivery and checkout

- **Pages:** `/cart`, `/checkout` (address → delivery method, slot or pickup location → payment →
  review), `/checkout/pay/<id>` (Stripe Payment Element), `/orders/<id>?t=<token>` (order status; the
  link is the guest's access, so keep it), `/account/orders`, `/account/addresses` (saved addresses and
  a preferred delivery method).
- **One pricing function.** The checkout page and `place_order` both price the cart with
  `private.compute_quote`: live prices, the customer group price, discounts, delivery options and fee,
  and tax. The browser sends the total it showed; if anything changed, the order is refused with
  `price_changed` and the page shows the new total. `packages/core` (`delivery.ts`, `pricing.ts`)
  mirrors the same rules in TypeScript, with tests for the same scenarios.
- **Delivery resolution:** zones (most specific match: postal pattern, then region, then country) →
  methods available in the zone → the customer's allowed methods (account settings override the group's)
  → cart rules (max weight, excluded products) → a bookable slot for same-day and scheduled, an open
  location for pickup. Fee: free shipping (account or group) → over the method's free-over threshold
  (after discounts) → account fee → group fee → zone fee → base fee. `get_available_delivery_methods`
  exposes the same result to staff.
- **`place_order` is one transaction.** Idempotency key first (a retry returns the same order), then
  the quote, the slot booking, discount usage and stock reservation, each guarded so that two shoppers
  can never both take the last unit, slot place or code use. Card orders reserve stock for
  `reservation_ttl_minutes` (15); unpaid orders are cancelled by pg_cron every minute and release their
  stock, slot and discount usage. COD orders are confirmed immediately.
- **Payments:** online payment goes through Stripe or Razorpay, whichever the Owner picked in admin →
  Settings → Payments (see "Payment gateways" below). The pay page starts the payment with the order's
  amount: a Stripe PaymentIntent (idempotency key `order-<id>`) or a Razorpay order (reused if one is
  already attached). The `stripe-webhook` and `razorpay-webhook` edge functions verify the signature,
  store the event once (`webhook_events (provider, event_id)` is unique) and queue it; pg_cron applies
  queued events every 5 seconds, idempotently, with retries and a dead-letter archive. A payment that
  arrives after its order expired is recorded and flagged for refund, not silently accepted.
- **Errors:** cart and checkout RPCs raise SQLSTATE `P0001` with a stable code (`out_of_stock`,
  `price_changed`, `slot_full`, …) and JSON detail. The route handlers map codes to HTTP statuses and the
  page shows a friendly message.
- **Abuse limits:** cart writes 300/min per IP, quotes 240/min, orders 30/min per IP and 10/min per cart.
  JSON endpoints reject requests whose `Origin` isn't the store.
- **CDN rule:** `/api/cart`, `/api/checkout/*`, `/api/orders/*`, `/cart`, `/checkout`, `/orders` and
  `/account` must bypass the CDN cache entirely (they are `no-store`, but miss-collapsing would still
  queue every shopper behind one request). See `tests/load/cdn/nginx.conf`.

## Admin

- **Screens:**
  - Dashboard
  - Orders: list, detail, new phone order, printable invoice and packing slip
  - Customers: list, profile, bulk delivery settings
  - Products: list and editor, categories
  - Inventory: list and per-variant stock
  - Audit log
  - Authentication settings

  Navigation and buttons follow the staff member's permissions. That is only cosmetic: every server
  action calls `requirePermission`, and Postgres checks the same JWT claims (RLS and
  `private.require_permission` in every `admin_*` function).
- **Lists:**
  - Each list is a route handler (`/api/orders`, `/api/customers`, `/api/inventory`, `/api/products`,
    `/api/audit`) that calls one `admin_*_list` database function.
  - Filters are validated (`@ecom/validation`) and paging uses keyset pagination with an opaque
    cursor, never `OFFSET`.
  - The client uses TanStack Query (infinite pages) and a TanStack Table whose rows are virtualized, so
    thousands of loaded rows stay smooth.
  - Filters live in the URL.
- **Writes:**
  - Order changes, refunds, cancellations, stock adjustments, customer blocking and bulk delivery
    settings each go through one `admin_*` function: one transaction, row locks, an audit entry with
    before/after.
  - Catalog edits are direct table writes with the staff JWT: RLS plus the publish guard trigger, and
    the row audit trigger records before/after.
  - Bulk status changes and stock adjustments update the screen at once (optimistic) and roll back on
    error.
- **Dashboard:** materialized views (`private.mv_sales_daily`, `mv_dashboard`, `mv_top_products_30d`)
  refreshed concurrently by pg_cron every 5 minutes. The page shows when they were last refreshed.
- **Refunds:**
  - Choose items or an amount, give a reason, and optionally restock shipped items.
  - The refund is recorded first (idempotency key from the form), then sent to the gateway that took
    the payment (Stripe with idempotency key `refund-<id>`; Razorpay with our refund id in the notes,
    checked before every attempt), then finalized.
  - A provider failure leaves it `pending` with a Retry button.
  - COD refunds are finalized immediately (cash is returned outside the system).
  - Cancelling releases reserved stock and voids or refunds the payment.
- **Phone orders:**
  - `/orders/new` searches customers and SKUs, previews the exact checkout quote (same
    `compute_quote`, same delivery rules, including the customer's account restrictions) and places the
    order through the same `place_order` code path.
  - A card order shows a pay link for the customer.
- **Customer delivery settings:**
  - Per customer on the profile: allowed methods, default, fee override, COD allowed or blocked, free
    shipping, notes.
  - In bulk by tag, by group, or from a CSV of emails or ids (up to 5,000 customers per run).
  - Checkout applies them from the next quote.
- **Blocking a customer** revokes all their sessions, and the auth hook refuses new tokens. *Force
  logout* revokes sessions without blocking.
- **Images:**
  - The browser asks the admin for a signed upload URL and sends the file straight to Storage (bucket
    `product-images`: images only, at most 10 MB).
  - The admin then confirms the object exists and records it.
  - Drag to reorder; arrow buttons for the keyboard.
- **Live new-order feed:** Supabase Realtime on `orders` inserts. RLS decides who receives them (staff
  with `orders.read`).

## Payment gateways: Stripe or Razorpay

Checkout takes online payment through one gateway at a time. The Owner picks it in **admin → Settings →
Payments** (Owner-only, `settings.payments`). The switch applies to new checkouts at once. Every order
remembers the gateway it was paid with, so refunds and cancellations of older orders still go to the
right one after you switch. Cash on delivery is switched on or off on the same page.

The code needs no changes to use either gateway: set its keys, point its webhook at the edge function,
and select it.

| | Stripe | Razorpay |
|---|---|---|
| Storefront + admin env | `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` |
| Webhook URL | `https://<project>.supabase.co/functions/v1/stripe-webhook` | `https://<project>.supabase.co/functions/v1/razorpay-webhook` |
| Webhook events | `payment_intent.succeeded`, `.payment_failed`, `.canceled` | `payment.captured`, `payment.failed`, `order.paid` |
| Webhook secret | `supabase secrets set STRIPE_WEBHOOK_SECRET=whsec_…` | `supabase secrets set RAZORPAY_WEBHOOK_SECRET=…` |
| Shopper pays with | Stripe Payment Element (cards, wallets) | Razorpay Checkout (cards, UPI, netbanking, wallets) |

Leave `STRIPE_API_BASE` and `RAZORPAY_API_BASE` empty outside local development. The settings page shows
whether each gateway's keys are set on the admin server, and refuses to switch to a gateway without
them. In Razorpay, turn on automatic capture (Account & Settings → Payment capture) so payments are
captured and `payment.captured` is sent.

**Store currency.** Razorpay sells in INR. The currency is `store_settings.currency` (default `USD`). It
has no admin page yet, so set it once in the Supabase SQL editor:

```sql
update public.store_settings set currency = 'INR' where id;
```

Prices are stored as whole amounts in the currency's smallest unit (paise for INR), and changing the
currency does not convert them. Enter or import your product prices in INR after switching.

