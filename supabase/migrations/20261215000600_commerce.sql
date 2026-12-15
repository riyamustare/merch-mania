-- =============================================================================
-- Commerce: carts, orders, order events (partitioned), payments, refunds,
-- returns, reservations, discounts.
-- place_order() and the cart RPCs land in phase 4.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Monthly range partition helper (used by order_events and audit_log)
-- -----------------------------------------------------------------------------
create or replace function private.ensure_monthly_partitions(
  p_parent text, p_from date, p_months_ahead integer default 3)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_month date := date_trunc('month', p_from)::date;
  v_end   date := (date_trunc('month', now()) + make_interval(months => p_months_ahead + 1))::date;
  v_name  text;
begin
  while v_month < v_end loop
    v_name := format('%s_%s', p_parent, to_char(v_month, 'YYYYMM'));
    -- Partitions live in `private` (not exposed by the Data API); they are only
    -- ever reached through the RLS-protected parent table in `public`.
    if to_regclass('private.' || v_name) is null then
      execute format(
        'create table private.%I partition of public.%I for values from (%L) to (%L)',
        v_name, p_parent, v_month, (v_month + interval '1 month')::date);
      execute format('alter table private.%I enable row level security', v_name);
      execute format('revoke all on private.%I from anon, authenticated', v_name);
    end if;
    v_month := (v_month + interval '1 month')::date;
  end loop;
end;
$$;
revoke all on function private.ensure_monthly_partitions(text, date, integer) from public;

-- -----------------------------------------------------------------------------
-- Carts
-- -----------------------------------------------------------------------------
create table public.carts (
  id              uuid primary key default gen_random_uuid(),
  profile_id      uuid references public.profiles (id) on delete cascade,
  anonymous_token uuid unique,
  currency        char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (profile_id is not null or anonymous_token is not null)
);
-- One cart per account (guest carts are merged into it on login).
create unique index carts_profile_id_idx on public.carts (profile_id) where profile_id is not null;
create index carts_updated_at_idx on public.carts (updated_at);

create table public.cart_items (
  cart_id    uuid not null references public.carts (id) on delete cascade,
  variant_id uuid not null references public.product_variants (id) on delete cascade,
  qty        integer not null check (qty between 1 and 999),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (cart_id, variant_id)
);
create index cart_items_variant_idx on public.cart_items (variant_id);

-- -----------------------------------------------------------------------------
-- Orders
-- -----------------------------------------------------------------------------
create sequence public.order_number_seq start with 100001;

create table public.orders (
  id                       uuid primary key default gen_random_uuid(),
  order_number             bigint not null unique default nextval('public.order_number_seq'),
  profile_id               uuid references public.profiles (id) on delete set null,
  contact_email            text,
  contact_phone            text,
  status                   public.order_status not null default 'pending',
  payment_status           public.payment_status not null default 'pending',
  fulfillment_status       public.fulfillment_status not null default 'unfulfilled',
  payment_provider         text not null check (payment_provider in ('stripe', 'cod')),
  delivery_method_id       uuid references public.delivery_methods (id) on delete set null,
  delivery_method_snapshot jsonb not null default '{}'::jsonb, -- name/type/eta/fee at time of order
  delivery_slot_id         uuid references public.delivery_slots (id) on delete set null,
  pickup_location_id       uuid references public.pickup_locations (id) on delete set null,
  shipping_address         jsonb not null, -- snapshot; later address edits never change past orders
  billing_address          jsonb,
  subtotal_cents           integer not null check (subtotal_cents >= 0),
  discount_cents           integer not null default 0 check (discount_cents >= 0),
  shipping_cents           integer not null default 0 check (shipping_cents >= 0),
  tax_cents                integer not null default 0 check (tax_cents >= 0),
  total_cents              integer not null check (total_cents >= 0),
  refunded_cents           integer not null default 0 check (refunded_cents >= 0),
  currency                 char(3) not null check (currency ~ '^[A-Z]{3}$'),
  discount_codes           text[] not null default '{}',
  customer_note            text check (length(customer_note) <= 1000),
  idempotency_key          uuid not null unique,
  placed_at                timestamptz not null default now(),
  cancelled_at             timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  check (contact_email is not null or contact_phone is not null or profile_id is not null),
  check (refunded_cents <= total_cents)
);
-- Keyset pagination + common admin filter/sort combos.
create index orders_placed_at_idx          on public.orders (placed_at desc, id desc);
create index orders_status_placed_idx      on public.orders (status, placed_at desc, id desc);
create index orders_payment_placed_idx     on public.orders (payment_status, placed_at desc, id desc);
create index orders_fulfillment_placed_idx on public.orders (fulfillment_status, placed_at desc, id desc);
create index orders_profile_placed_idx     on public.orders (profile_id, placed_at desc, id desc);
create index orders_delivery_method_idx    on public.orders (delivery_method_id, placed_at desc);
create index orders_delivery_slot_idx      on public.orders (delivery_slot_id);
create index orders_pickup_location_idx    on public.orders (pickup_location_id);
create index orders_contact_email_idx      on public.orders (lower(contact_email)) where contact_email is not null;

create table public.order_items (
  id               uuid primary key default gen_random_uuid(),
  order_id         uuid not null references public.orders (id) on delete cascade,
  variant_id       uuid references public.product_variants (id) on delete set null,
  product_id       uuid references public.products (id) on delete set null,
  sku              text not null,
  title            text not null,
  variant_title    text not null default '',
  options          jsonb not null default '{}'::jsonb,
  unit_price_cents integer not null check (unit_price_cents >= 0),
  qty              integer not null check (qty > 0),
  discount_cents   integer not null default 0 check (discount_cents >= 0),
  refunded_qty     integer not null default 0 check (refunded_qty >= 0),
  created_at       timestamptz not null default now(),
  check (refunded_qty <= qty)
);
create index order_items_order_idx   on public.order_items (order_id);
create index order_items_variant_idx on public.order_items (variant_id);
create index order_items_product_idx on public.order_items (product_id);

-- Full order timeline. Partitioned by month: it grows several rows per order.
create table public.order_events (
  id         uuid not null default gen_random_uuid(),
  order_id   uuid not null references public.orders (id) on delete cascade,
  type       text not null check (type ~ '^[a-z_.]+$'),
  payload    jsonb not null default '{}'::jsonb,
  is_public  boolean not null default false, -- shown to the customer on order tracking
  actor_id   uuid,                           -- no FK: keep history if the actor is deleted
  request_id text,
  created_at timestamptz not null default now(),
  primary key (id, created_at)
) partition by range (created_at);
create index order_events_order_idx on public.order_events (order_id, created_at);
create index order_events_actor_idx on public.order_events (actor_id) where actor_id is not null;
create table private.order_events_default partition of public.order_events default;
alter table private.order_events_default enable row level security;
revoke all on private.order_events_default from anon, authenticated;
select private.ensure_monthly_partitions('order_events', (now() - interval '24 months')::date, 3);

create table public.payments (
  id           uuid primary key default gen_random_uuid(),
  order_id     uuid not null references public.orders (id) on delete cascade,
  provider     text not null check (provider in ('stripe', 'cod')),
  provider_ref text,
  amount_cents integer not null check (amount_cents >= 0),
  currency     char(3) not null,
  status       public.payment_record_status not null default 'pending',
  raw          jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (provider, provider_ref)
);
create index payments_order_idx on public.payments (order_id);
create index payments_status_idx on public.payments (status, created_at desc);

create table public.refunds (
  id           uuid primary key default gen_random_uuid(),
  order_id     uuid not null references public.orders (id) on delete cascade,
  payment_id   uuid references public.payments (id) on delete set null,
  amount_cents integer not null check (amount_cents > 0),
  reason       text not null default '',
  items        jsonb not null default '[]'::jsonb,
  restock      boolean not null default false,
  status       public.refund_status not null default 'pending',
  provider_ref text,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index refunds_order_idx      on public.refunds (order_id);
create index refunds_payment_idx    on public.refunds (payment_id);
create index refunds_created_by_idx on public.refunds (created_by);

create table public.returns (
  id         uuid primary key default gen_random_uuid(),
  order_id   uuid not null references public.orders (id) on delete cascade,
  status     public.return_status not null default 'requested',
  items      jsonb not null default '[]'::jsonb,
  reason     text not null default '',
  resolution text check (resolution in ('refund', 'store_credit', 'exchange')),
  restock    boolean not null default true,
  handled_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index returns_order_idx      on public.returns (order_id);
create index returns_status_idx     on public.returns (status, created_at desc);
create index returns_handled_by_idx on public.returns (handled_by);

create table public.inventory_reservations (
  id          uuid primary key default gen_random_uuid(),
  cart_id     uuid references public.carts (id) on delete cascade,
  order_id    uuid references public.orders (id) on delete cascade,
  variant_id  uuid not null references public.product_variants (id) on delete cascade,
  location_id uuid not null references public.inventory_locations (id) on delete restrict,
  qty         integer not null check (qty > 0),
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now(),
  check (cart_id is not null or order_id is not null)
);
create index inventory_reservations_cart_idx     on public.inventory_reservations (cart_id);
create index inventory_reservations_order_idx    on public.inventory_reservations (order_id);
create index inventory_reservations_variant_idx  on public.inventory_reservations (variant_id);
create index inventory_reservations_location_idx on public.inventory_reservations (location_id);
create index inventory_reservations_expires_idx  on public.inventory_reservations (expires_at);

-- -----------------------------------------------------------------------------
-- Discounts
-- -----------------------------------------------------------------------------
create table public.discounts (
  id                    uuid primary key default gen_random_uuid(),
  code                  text unique check (code = upper(code) and code ~ '^[A-Z0-9_-]{3,40}$'), -- null = automatic
  title                 text not null,
  type                  public.discount_type not null,
  -- percent: basis points (1000 = 10%); fixed: cents; free_shipping: ignored;
  -- bxgy: see config {"buy_qty":2,"get_qty":1,"get_percent_bps":10000}
  value                 integer not null default 0 check (value >= 0),
  config                jsonb not null default '{}'::jsonb,
  min_subtotal_cents    integer not null default 0 check (min_subtotal_cents >= 0),
  starts_at             timestamptz,
  ends_at               timestamptz,
  usage_limit           integer check (usage_limit > 0),
  usage_count           integer not null default 0 check (usage_count >= 0),
  per_customer_limit    integer check (per_customer_limit > 0),
  eligible_group_ids    uuid[],
  eligible_product_ids  uuid[],
  eligible_category_ids uuid[],
  stackable             boolean not null default false,
  is_active             boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (type <> 'percent' or value <= 10000),
  check (ends_at is null or starts_at is null or ends_at > starts_at),
  check (usage_limit is null or usage_count <= usage_limit)
);
create index discounts_automatic_idx on public.discounts (is_active, starts_at, ends_at) where code is null;
create index discounts_created_idx on public.discounts (created_at desc, id desc);

create table public.discount_redemptions (
  id           uuid primary key default gen_random_uuid(),
  discount_id  uuid not null references public.discounts (id) on delete cascade,
  order_id     uuid not null references public.orders (id) on delete cascade,
  profile_id   uuid references public.profiles (id) on delete set null,
  amount_cents integer not null check (amount_cents >= 0),
  created_at   timestamptz not null default now(),
  unique (discount_id, order_id)
);
create index discount_redemptions_order_idx   on public.discount_redemptions (order_id);
create index discount_redemptions_profile_idx on public.discount_redemptions (profile_id, discount_id);

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
alter table public.carts                  enable row level security;
alter table public.cart_items             enable row level security;
alter table public.orders                 enable row level security;
alter table public.order_items            enable row level security;
alter table public.order_events           enable row level security;
alter table public.payments               enable row level security;
alter table public.refunds                enable row level security;
alter table public.returns                enable row level security;
alter table public.inventory_reservations enable row level security;
alter table public.discounts              enable row level security;
alter table public.discount_redemptions   enable row level security;

-- Carts: account carts via RLS; guest carts only through security definer RPCs
-- keyed by anonymous_token (phase 4).
create policy "own cart or orders.read" on public.carts
  for select to authenticated
  using (profile_id = (select auth.uid()) or (select private.has_permission('orders.read')));
create policy "own cart insert" on public.carts
  for insert to authenticated with check (profile_id = (select auth.uid()) and anonymous_token is null);
create policy "own cart update" on public.carts
  for update to authenticated
  using (profile_id = (select auth.uid())) with check (profile_id = (select auth.uid()));
create policy "own cart delete" on public.carts
  for delete to authenticated using (profile_id = (select auth.uid()));

-- The sub-select is uncorrelated (one cart per user), so it runs once per statement.
create policy "own cart items or orders.read" on public.cart_items
  for select to authenticated
  using (cart_id in (select c.id from public.carts c where c.profile_id = (select auth.uid()))
         or (select private.has_permission('orders.read')));
create policy "own cart items insert" on public.cart_items
  for insert to authenticated
  with check (cart_id in (select c.id from public.carts c where c.profile_id = (select auth.uid())));
create policy "own cart items update" on public.cart_items
  for update to authenticated
  using (cart_id in (select c.id from public.carts c where c.profile_id = (select auth.uid())))
  with check (cart_id in (select c.id from public.carts c where c.profile_id = (select auth.uid())));
create policy "own cart items delete" on public.cart_items
  for delete to authenticated
  using (cart_id in (select c.id from public.carts c where c.profile_id = (select auth.uid())));

-- Orders are created only by place_order() (security definer); customers read their own.
create policy "own orders or orders.read" on public.orders
  for select to authenticated
  using (profile_id = (select auth.uid()) or (select private.has_permission('orders.read')));
create policy "orders.edit updates orders" on public.orders
  for update to authenticated
  using ((select private.has_permission('orders.edit')))
  with check ((select private.has_permission('orders.edit')));

create policy "own order items or orders.read" on public.order_items
  for select to authenticated
  using (order_id in (select o.id from public.orders o where o.profile_id = (select auth.uid()))
         or (select private.has_permission('orders.read')));

create policy "own public order events or orders.read" on public.order_events
  for select to authenticated
  using ((is_public and order_id in (select o.id from public.orders o where o.profile_id = (select auth.uid())))
         or (select private.has_permission('orders.read')));
create policy "orders.edit adds order events" on public.order_events
  for insert to authenticated
  with check ((select private.has_permission('orders.edit')) and actor_id = (select auth.uid()));

create policy "orders.read reads payments" on public.payments
  for select to authenticated using ((select private.has_permission('orders.read')));

create policy "orders.read reads refunds" on public.refunds
  for select to authenticated using ((select private.has_permission('orders.read')));

create policy "own returns or returns.read" on public.returns
  for select to authenticated
  using (order_id in (select o.id from public.orders o where o.profile_id = (select auth.uid()))
         or (select private.has_permission('returns.read')));
create policy "returns.manage updates returns" on public.returns
  for update to authenticated
  using ((select private.has_permission('returns.manage')))
  with check ((select private.has_permission('returns.manage')));

create policy "inventory.read reads reservations" on public.inventory_reservations
  for select to authenticated using ((select private.has_permission('inventory.read')));

create policy "discounts.read reads discounts" on public.discounts
  for select to authenticated using ((select private.has_permission('discounts.read')));
create policy "discounts.write writes discounts (insert)" on public.discounts
  for insert to authenticated with check ((select private.has_permission('discounts.write')));
create policy "discounts.write writes discounts (update)" on public.discounts
  for update to authenticated using ((select private.has_permission('discounts.write'))) with check ((select private.has_permission('discounts.write')));
create policy "discounts.write writes discounts (delete)" on public.discounts
  for delete to authenticated using ((select private.has_permission('discounts.write')));

create policy "discounts.read reads redemptions" on public.discount_redemptions
  for select to authenticated using ((select private.has_permission('discounts.read')));

select private.ensure_updated_at_triggers();
select private.harden_grants();
