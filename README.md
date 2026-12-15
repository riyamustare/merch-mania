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
packages/config      TS / ESLint / Tailwind presets
supabase/migrations  Schema, RLS, functions, indexes (never edit the DB by hand)
supabase/tests       pgTAP: schema guarantees, RLS isolation, RBAC
supabase/seed.sql    5k products, 20k customers, 50k orders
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
supabase db reset
```

`db reset` rebuilds everything from migrations and loads the seed (~35s). Put the keys printed by
`supabase status -o env` into `apps/*/.env.local` (see `.env.example`), then:

```bash
pnpm dev
```

Storefront: http://localhost:3000 · Admin: http://localhost:3001 · Health: `/api/health` on both.

Dev logins (password `Password123!`): `owner@`, `admin@`, `catalog@`, `orders@`, `support@`,
`warehouse@`, `analyst@example.com` (staff), `customer1@` … `customer20000@example.com`.
Local SMS OTP test numbers: `+14155550100`, `+14155550101`, code `123456`.

> If your network blocks GHCR/ECR image downloads, prefix Supabase CLI commands with
> `SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io` to pull the same images from Docker Hub.

## Checks

| Command | What it does |
|---|---|
| `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` | All packages via Turborepo |
| `supabase test db` | pgTAP: RLS on every table, FK index coverage, customer isolation, per-role RBAC, MFA + deactivation enforcement |
| `supabase db lint --level warning` | plpgsql static checks |
| `supabase db advisors --level warn` | Supabase security + performance advisors |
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
