# ecom

Ecommerce platform: a shopper **storefront** and a staff **admin** panel (two separate Next.js
deployments) sharing one Supabase backend. Built for 1,000 concurrent shoppers, load-tested for 3,000.

```
apps/storefront      Next.js shopper site (anon key + user JWT; RLS always applies)
apps/admin           Next.js admin (admin.<domain>; staff JWT with aal2; service role only server-side)
packages/core        Pure domain logic: money, order state machine (+ pricing/delivery in phase 4)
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
`local-upstash-token`), used for rate limits and the settings cache.

```bash
supabase db reset
```

`db reset` rebuilds everything from migrations and loads the seed (~35s). Put the keys printed by
`supabase status -o env` into `apps/*/.env.local` (see `.env.example`), then:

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
| `pnpm --filter @ecom/e2e e2e` | Playwright: shopper email/phone flows, admin auth toggles, role checks. Needs Supabase, the compose services and built apps (`pnpm build`); it starts both apps itself |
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
