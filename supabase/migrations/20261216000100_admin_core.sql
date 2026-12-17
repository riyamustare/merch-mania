-- =============================================================================
-- Phase 5: admin core
--   * permission guards tightened (customer status, product publishing)
--   * indexes for every admin filter and sort
--   * dashboard materialized views, refreshed by pg_cron every 5 minutes
--   * admin RPCs: orders (list, detail, notes, bulk status, cancel, refunds,
--     address/delivery edits, manual orders), customers (list, detail, block,
--     force logout, bulk account delivery), inventory (list, adjust, history),
--     catalog list, audit log
--   * Realtime publication for the admin live order feed
--
-- Every public admin_* function is SECURITY DEFINER, checks the caller's
-- permission claim first (private.require_permission) and is executable by
-- `authenticated` only. RLS still applies to every direct table access the
-- admin app makes (defence in depth: the app's requirePermission() checks the
-- same claims before calling).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
create or replace function private.require_permission(p_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.has_permission(p_permission) then
    raise exception 'forbidden'
      using errcode = '42501', detail = jsonb_build_object('permission', p_permission)::text;
  end if;
end;
$$;
revoke all on function private.require_permission(text) from public;

create or replace function private.store_tz()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.timezone from public.store_settings s limit 1), 'UTC');
$$;
revoke all on function private.store_tz() from public;

create or replace function private.order_prefix()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.order_number_prefix from public.store_settings s limit 1), '');
$$;
revoke all on function private.order_prefix() from public;

-- The order state machines, mirrored from packages/core/src/order-state.ts
-- (a unit test in packages/core checks the two stay identical).
create or replace function private.order_transition_ok(p_field text, p_from text, p_to text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce((case p_field
    when 'status' then '{
      "pending":    ["confirmed", "cancelled"],
      "confirmed":  ["processing", "cancelled"],
      "processing": ["completed", "cancelled"]}'::jsonb
    when 'payment_status' then '{
      "pending":            ["authorized", "paid", "failed", "voided"],
      "authorized":         ["paid", "voided", "failed"],
      "paid":               ["partially_refunded", "refunded"],
      "partially_refunded": ["partially_refunded", "refunded"],
      "failed":             ["pending", "paid", "voided"]}'::jsonb
    when 'fulfillment_status' then '{
      "unfulfilled":      ["packed", "cancelled"],
      "packed":           ["shipped", "ready_for_pickup", "unfulfilled", "cancelled"],
      "shipped":          ["delivered", "returned"],
      "ready_for_pickup": ["picked_up", "cancelled"],
      "delivered":        ["returned"],
      "picked_up":        ["returned"]}'::jsonb
  end) -> p_from ? p_to, false);
$$;
revoke all on function private.order_transition_ok(text, text, text) from public;

create or replace function private.is_staff_user(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.staff_members sm where sm.user_id = p_user);
$$;
revoke all on function private.is_staff_user(uuid) from public;

-- -----------------------------------------------------------------------------
-- Guards
-- -----------------------------------------------------------------------------
-- Blocking/unblocking is its own permission (customers.block), not part of
-- customers.edit. Staff normally go through admin_set_customer_status.
create or replace function private.guard_profile_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if not private.has_permission('customers.edit') then
      if new.email is distinct from old.email
         or new.email_verified is distinct from old.email_verified
         or new.phone is distinct from old.phone
         or new.phone_verified is distinct from old.phone_verified
         or new.customer_group_id is distinct from old.customer_group_id
         or new.status is distinct from old.status
         or new.anonymized_at is distinct from old.anonymized_at
         or new.id is distinct from old.id then
        raise exception 'not allowed to change protected profile fields' using errcode = '42501';
      end if;
    end if;
    if new.status is distinct from old.status and not private.has_permission('customers.block') then
      raise exception 'not allowed to block or unblock customers' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

-- Changing a product's status or scheduling it needs catalog.publish; plain
-- edits only need catalog.write. (The insert policy already requires a new
-- product to be a draft unless the caller can publish.)
create or replace function private.guard_product_publish()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and not private.has_permission('catalog.publish') then
    if tg_op = 'INSERT' and new.publish_at is not null then
      raise exception 'not allowed to schedule publishing' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and (new.status is distinct from old.status or new.publish_at is distinct from old.publish_at) then
      raise exception 'not allowed to change product status' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.guard_product_publish() from public;

create trigger guard_product_publish
  before insert or update on public.products
  for each row execute function private.guard_product_publish();

-- -----------------------------------------------------------------------------
-- Indexes for admin filters and sorts (orders already has status / payment /
-- fulfilment / customer / placed_at / email indexes, all ending in placed_at
-- desc, id desc for keyset pagination).
-- -----------------------------------------------------------------------------
create index orders_contact_phone_idx on public.orders (contact_phone) where contact_phone is not null;
drop index if exists public.orders_delivery_method_idx;
create index orders_delivery_method_idx on public.orders (delivery_method_id, placed_at desc, id desc);
create index orders_provider_placed_idx on public.orders (payment_provider, placed_at desc, id desc);
create index product_variants_sku_pattern_idx on public.product_variants (sku text_pattern_ops);
create index products_created_idx on public.products (created_at desc, id desc);
create index audit_log_entity_type_idx on public.audit_log (entity_type, created_at desc);
create index inventory_adjustments_created_idx on public.inventory_adjustments (created_at desc);

-- Refund requests are idempotent: a double-submitted form can't refund twice.
alter table public.refunds add column idempotency_key uuid unique;

-- -----------------------------------------------------------------------------
-- Dashboard: materialized views, never live aggregates. pg_cron refreshes them
-- every 5 minutes (CONCURRENTLY, so readers never block).
-- -----------------------------------------------------------------------------
create materialized view private.mv_sales_daily as
select (o.placed_at at time zone private.store_tz())::date                                  as day,
       (count(*) filter (where o.status <> 'cancelled'))::integer                           as orders,
       coalesce(sum(o.total_cents) filter (where o.status <> 'cancelled'), 0)::bigint        as gross_cents,
       coalesce(sum(o.refunded_cents), 0)::bigint                                           as refunded_cents,
       (count(*) filter (where o.status = 'cancelled'))::integer                            as cancelled,
       (count(distinct coalesce(o.profile_id::text, lower(o.contact_email), o.contact_phone))
          filter (where o.status <> 'cancelled'))::integer                                  as customers
  from public.orders o
 where o.placed_at >= now() - interval '400 days'
 group by 1;
create unique index mv_sales_daily_day_idx on private.mv_sales_daily (day);

create materialized view private.mv_dashboard as
with s as (
  select private.store_tz() as tz,
         coalesce((select st.low_stock_threshold from public.store_settings st limit 1), 5) as threshold
), stock as (
  select v.id, coalesce(sum(il.on_hand - il.reserved), 0) as available
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.status = 'active'
    left join public.inventory_levels il on il.variant_id = v.id
   where v.is_active
   group by v.id
)
select 1 as id,
       now() as refreshed_at,
       (select count(*) from public.orders o where o.status = 'pending')::integer as awaiting_payment,
       (select count(*) from public.orders o
         where o.status in ('confirmed', 'processing') and o.fulfillment_status in ('unfulfilled', 'packed'))::integer as awaiting_fulfilment,
       (select count(*) from public.orders o
         where o.status in ('confirmed', 'processing') and o.fulfillment_status = 'ready_for_pickup')::integer as awaiting_pickup,
       (select count(*) from stock, s where stock.available > 0 and stock.available <= s.threshold)::integer as low_stock,
       (select count(*) from stock where stock.available <= 0)::integer as out_of_stock,
       (select count(*) from public.carts c, s
         where c.updated_at >= ((now() at time zone s.tz)::date)::timestamp at time zone s.tz)::integer as carts_today,
       (select s.threshold from s) as low_stock_threshold;
create unique index mv_dashboard_id_idx on private.mv_dashboard (id);

create materialized view private.mv_top_products_30d as
select oi.product_id,
       max(oi.title) as title,
       sum(oi.qty - oi.refunded_qty)::integer as units,
       sum(oi.unit_price_cents * oi.qty - oi.discount_cents)::bigint as revenue_cents
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
 where o.placed_at >= now() - interval '30 days'
   and o.status <> 'cancelled'
   and oi.product_id is not null
 group by oi.product_id;
create unique index mv_top_products_30d_product_idx on private.mv_top_products_30d (product_id);
create index mv_top_products_30d_revenue_idx on private.mv_top_products_30d (revenue_cents desc);

revoke all on private.mv_sales_daily, private.mv_dashboard, private.mv_top_products_30d from public, anon, authenticated;

create or replace function private.refresh_dashboard()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  refresh materialized view concurrently private.mv_sales_daily;
  refresh materialized view concurrently private.mv_dashboard;
  refresh materialized view concurrently private.mv_top_products_30d;
end;
$$;
revoke all on function private.refresh_dashboard() from public;

select cron.schedule('refresh-dashboard', '*/5 * * * *', 'select private.refresh_dashboard()');

create or replace function public.admin_dashboard()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone private.store_tz())::date;
  d       private.mv_dashboard;
  t       private.mv_sales_daily;
  y       private.mv_sales_daily;
begin
  perform private.require_permission('reports.read');
  select * into d from private.mv_dashboard limit 1;
  select * into t from private.mv_sales_daily where day = v_today;
  select * into y from private.mv_sales_daily where day = v_today - 1;
  return jsonb_build_object(
    'refreshed_at', d.refreshed_at,
    'today', jsonb_build_object(
      'day', v_today,
      'orders', coalesce(t.orders, 0),
      'gross_cents', coalesce(t.gross_cents, 0),
      'refunded_cents', coalesce(t.refunded_cents, 0),
      'aov_cents', case when coalesce(t.orders, 0) > 0 then round(t.gross_cents::numeric / t.orders)::bigint else 0 end,
      'conversion', case when coalesce(d.carts_today, 0) > 0
                         then round(least(coalesce(t.orders, 0)::numeric / d.carts_today, 1), 4) else null end,
      'carts', coalesce(d.carts_today, 0)),
    'yesterday', jsonb_build_object(
      'orders', coalesce(y.orders, 0),
      'gross_cents', coalesce(y.gross_cents, 0)),
    'awaiting_payment', coalesce(d.awaiting_payment, 0),
    'awaiting_fulfilment', coalesce(d.awaiting_fulfilment, 0),
    'awaiting_pickup', coalesce(d.awaiting_pickup, 0),
    'low_stock', coalesce(d.low_stock, 0),
    'out_of_stock', coalesce(d.out_of_stock, 0),
    'low_stock_threshold', d.low_stock_threshold,
    'last_30_days', coalesce((
      select jsonb_agg(jsonb_build_object('day', g.day::date, 'orders', coalesce(m.orders, 0), 'gross_cents', coalesce(m.gross_cents, 0)) order by g.day)
        from generate_series(v_today - 29, v_today, interval '1 day') as g(day)
        left join private.mv_sales_daily m on m.day = g.day::date), '[]'::jsonb),
    'top_products', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.revenue_cents desc)
        from (select * from private.mv_top_products_30d order by revenue_cents desc limit 10) x), '[]'::jsonb));
end;
$$;

-- -----------------------------------------------------------------------------
-- place_order, refactored so staff can place manual/phone orders through the
-- exact same code path (pricing, delivery rules, discounts, stock). The body
-- is unchanged apart from: the customer comes from p_uid instead of auth.uid(),
-- an explicit (temporary) cart can be passed, and the order.placed event
-- records the acting staff member and the channel.
-- -----------------------------------------------------------------------------
create or replace function private.place_order_core(
  p_uid uuid,
  p_cart_id uuid,
  p_actor uuid,
  p_channel text,
  p_idempotency_key uuid,
  p_payment_provider text,
  p_delivery_method_id uuid,
  p_expected_total_cents integer,
  p_cart_token uuid default null,
  p_address jsonb default null,
  p_address_id uuid default null,
  p_delivery_slot_id uuid default null,
  p_pickup_location_id uuid default null,
  p_discount_code text default null,
  p_contact jsonb default '{}'::jsonb,
  p_customer_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := p_uid;
  v_existing  public.orders;
  v_order     public.orders;
  v_cart      uuid;
  v_profile   public.profiles;
  v_email     text;
  v_phone     text;
  v_key       text;
  v_address   jsonb;
  v_q         jsonb;
  v_method    jsonb;
  v_ttl       integer;
  v_expires   timestamptz;
  v_slot      jsonb;
  v_pickup    jsonb;
  v_ship_addr jsonb;
  v_rid       text := left(private.request_header('x-request-id'), 100);
  v_need      integer;
  v_take      integer;
  l           jsonb;
  d           jsonb;
  loc         record;
begin
  if p_idempotency_key is null then
    perform private.checkout_error('invalid_request', '{"field":"idempotency_key"}');
  end if;

  -- 1. Idempotency
  perform pg_advisory_xact_lock(hashtextextended('place_order:' || p_idempotency_key::text, 0));
  select * into v_existing from public.orders where idempotency_key = p_idempotency_key;
  if found then
    if (v_uid is not null and v_existing.profile_id = v_uid)
       or (v_uid is null and v_existing.profile_id is null and v_existing.checkout_token = p_cart_token) then
      return private.order_result(v_existing, true);
    end if;
    perform private.checkout_error('idempotency_conflict');
  end if;

  -- 2. Cart, customer, contact, address
  if p_cart_id is not null then
    -- Staff-created (manual/phone) orders use a temporary cart built for the call.
    select c.id into v_cart from public.carts c where c.id = p_cart_id for update;
    if v_uid is not null then
      select * into v_profile from public.profiles where id = v_uid;
      if v_profile.status = 'blocked' then
        perform private.checkout_error('customer_blocked');
      end if;
    end if;
  elsif v_uid is not null then
    select c.id into v_cart from public.carts c where c.profile_id = v_uid for update;
    select * into v_profile from public.profiles where id = v_uid;
    if v_profile.status = 'blocked' then
      perform private.checkout_error('customer_blocked');
    end if;
  elsif p_cart_token is not null then
    select c.id into v_cart from public.carts c where c.anonymous_token = p_cart_token and c.profile_id is null for update;
  end if;
  if v_cart is null or not exists (select 1 from public.cart_items ci where ci.cart_id = v_cart) then
    perform private.checkout_error('cart_empty');
  end if;

  v_email := lower(nullif(trim(coalesce(p_contact ->> 'email', '')), ''));
  v_phone := nullif(trim(coalesce(p_contact ->> 'phone', '')), '');
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then v_email := null; end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{6,14}$' then v_phone := null; end if;
  v_email := coalesce(v_email, v_profile.email);
  v_phone := coalesce(v_phone, v_profile.phone);
  if v_uid is null and v_email is null and v_phone is null then
    perform private.checkout_error('contact_required');
  end if;
  v_key := private.customer_key(v_uid, jsonb_build_object('email', v_email, 'phone', v_phone));

  v_address := private.address_snapshot(v_uid, p_address_id, p_address);
  if not private.address_is_complete(v_address) then
    perform private.checkout_error('invalid_address');
  end if;

  -- 3. Server-side quote and validation
  v_q := private.compute_quote(v_cart, v_uid, v_address, p_delivery_method_id, p_delivery_slot_id,
                               p_pickup_location_id, p_discount_code, v_key);
  if jsonb_array_length(v_q -> 'problems') > 0 then
    perform private.checkout_error(v_q -> 'problems' -> 0 ->> 'code', jsonb_build_object('problems', v_q -> 'problems'));
  end if;
  v_method := nullif(v_q -> 'delivery_method', 'null'::jsonb);
  if v_method is null then
    perform private.checkout_error('delivery_unavailable');
  end if;
  if not (v_q ->> 'slot_ok')::boolean then
    perform private.checkout_error('slot_unavailable');
  end if;
  if not (v_q ->> 'pickup_ok')::boolean then
    perform private.checkout_error('pickup_location_required');
  end if;
  if not ((v_q -> 'payment_providers') ? coalesce(p_payment_provider, '')) then
    perform private.checkout_error('payment_unavailable');
  end if;
  if nullif(trim(coalesce(p_discount_code, '')), '') is not null and v_q ->> 'discount_code_status' <> 'applied' then
    perform private.checkout_error('discount_unavailable', jsonb_build_object('status', v_q -> 'discount_code_status'));
  end if;
  if p_expected_total_cents is distinct from (v_q ->> 'total_cents')::integer then
    perform private.checkout_error('price_changed', jsonb_build_object('total_cents', (v_q ->> 'total_cents')::integer));
  end if;

  select x into v_slot from jsonb_array_elements(v_method -> 'slots') x where (x ->> 'id')::uuid = p_delivery_slot_id;
  select x into v_pickup from jsonb_array_elements(v_method -> 'pickup_locations') x where (x ->> 'id')::uuid = p_pickup_location_id;
  v_ship_addr := case when v_pickup is not null
                      then (v_pickup -> 'address') || jsonb_build_object('full_name', v_address ->> 'full_name', 'pickup_location', v_pickup ->> 'name')
                      else v_address end;

  -- 4. Order, items, payment, events
  insert into public.orders (
    profile_id, contact_email, contact_phone, status, payment_status, payment_provider,
    delivery_method_id, delivery_method_snapshot, delivery_slot_id, pickup_location_id,
    shipping_address, billing_address, subtotal_cents, discount_cents, shipping_cents, tax_cents, total_cents,
    currency, discount_codes, customer_note, idempotency_key, checkout_token)
  values (
    v_uid, v_email, v_phone,
    case when p_payment_provider = 'cod' then 'confirmed' else 'pending' end::public.order_status,
    'pending', p_payment_provider,
    p_delivery_method_id,
    jsonb_build_object('code', v_method ->> 'code', 'name', v_method ->> 'name', 'type', v_method ->> 'type',
                       'eta_min_days', (v_method ->> 'eta_min_days')::integer, 'eta_max_days', (v_method ->> 'eta_max_days')::integer,
                       'fee_cents', (v_q ->> 'shipping_fee_cents')::integer,
                       'shipping_discount_cents', (v_q ->> 'shipping_discount_cents')::integer,
                       'slot', v_slot - 'remaining', 'pickup_location', v_pickup),
    case when v_slot is not null then p_delivery_slot_id end,
    case when v_pickup is not null then p_pickup_location_id end,
    v_ship_addr, v_address,
    (v_q ->> 'subtotal_cents')::integer, (v_q ->> 'discount_cents')::integer + (v_q ->> 'shipping_discount_cents')::integer,
    (v_q ->> 'shipping_fee_cents')::integer, (v_q ->> 'tax_cents')::integer, (v_q ->> 'total_cents')::integer,
    v_q ->> 'currency',
    coalesce((select array_agg(a ->> 'code') from jsonb_array_elements(v_q -> 'discounts') a where a ->> 'code' is not null), '{}'),
    left(nullif(trim(p_customer_note), ''), 1000),
    p_idempotency_key,
    case when v_uid is null then p_cart_token end)
  returning * into v_order;

  insert into public.order_items (order_id, variant_id, product_id, sku, title, variant_title, options, unit_price_cents, qty, discount_cents)
  select v_order.id, (i ->> 'variant_id')::uuid, (i ->> 'product_id')::uuid, i ->> 'sku', i ->> 'title',
         coalesce(i ->> 'variant_title', ''), i -> 'options', (i ->> 'unit_price_cents')::integer, (i ->> 'qty')::integer,
         (i ->> 'discount_cents')::integer
    from jsonb_array_elements(v_q -> 'items') i;

  insert into public.payments (order_id, provider, amount_cents, currency)
  values (v_order.id, p_payment_provider, v_order.total_cents, v_order.currency);

  insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
  values (v_order.id, 'order.placed',
          jsonb_build_object('total_cents', v_order.total_cents, 'payment_provider', p_payment_provider,
                             'delivery_method', v_method ->> 'name', 'channel', p_channel),
          true, coalesce(p_actor, v_uid), v_rid);

  -- 5a. Slot
  if v_slot is not null then
    update public.delivery_slots set booked = booked + 1
     where id = p_delivery_slot_id and method_id = p_delivery_method_id and booked < capacity;
    if not found then
      perform private.checkout_error('slot_full');
    end if;
  end if;

  -- 5b. Discount usage (by id) and per-customer limits
  for d in select a from jsonb_array_elements(v_q -> 'discounts') a order by a ->> 'id' loop
    if (d ->> 'usage_limited')::boolean then
      update public.discounts set usage_count = usage_count + 1
       where id = (d ->> 'id')::uuid and usage_count < usage_limit;
      if not found then
        perform private.checkout_error('discount_unavailable', jsonb_build_object('status', 'exhausted'));
      end if;
    end if;
    if d ->> 'per_customer_limit' is not null and v_key is not null then
      perform pg_advisory_xact_lock(hashtextextended('discount:' || (d ->> 'id') || ':' || v_key, 0));
      if (select count(*) from public.discount_redemptions dr
           where dr.discount_id = (d ->> 'id')::uuid and dr.customer_key = v_key) >= (d ->> 'per_customer_limit')::integer then
        perform private.checkout_error('discount_unavailable', jsonb_build_object('status', 'limit_reached'));
      end if;
    end if;
    insert into public.discount_redemptions (discount_id, order_id, profile_id, amount_cents, customer_key)
    values ((d ->> 'id')::uuid, v_order.id, v_uid,
            case when d ->> 'type' = 'free_shipping' then (v_q ->> 'shipping_discount_cents')::integer
                 else (d ->> 'amount_cents')::integer end,
            v_key);
  end loop;

  -- 5c. Stock, last. Card payments hold stock until the reservation expires;
  -- Cash on Delivery orders are confirmed, so their reservation never expires.
  select s.reservation_ttl_minutes into v_ttl from public.store_settings s limit 1;
  v_expires := case when p_payment_provider = 'cod' then 'infinity'::timestamptz
                    else now() + make_interval(mins => coalesce(v_ttl, 15)) end;
  for l in select i from jsonb_array_elements(v_q -> 'items') i order by i ->> 'variant_id' loop
    v_need := (l ->> 'qty')::integer;
    for loc in
      select il.location_id from public.inventory_levels il
       where il.variant_id = (l ->> 'variant_id')::uuid and il.on_hand - il.reserved > 0
       order by il.location_id
    loop
      exit when v_need = 0;
      with cur as (
        select il.variant_id, il.location_id, least(v_need, il.on_hand - il.reserved) as take
          from public.inventory_levels il
         where il.variant_id = (l ->> 'variant_id')::uuid and il.location_id = loc.location_id
           for update
      )
      update public.inventory_levels il set reserved = il.reserved + cur.take
        from cur
       where il.variant_id = cur.variant_id and il.location_id = cur.location_id and cur.take > 0
      returning cur.take into v_take;
      if v_take > 0 then
        insert into public.inventory_reservations (order_id, variant_id, location_id, qty, expires_at)
        values (v_order.id, (l ->> 'variant_id')::uuid, loc.location_id, v_take, v_expires);
        v_need := v_need - v_take;
      end if;
      v_take := null;
    end loop;
    if v_need > 0 then
      perform private.checkout_error('out_of_stock', jsonb_build_object(
        'problems', jsonb_build_array(jsonb_build_object('code', 'out_of_stock', 'variant_id', l -> 'variant_id', 'title', l -> 'title'))));
    end if;
  end loop;

  -- 6. Empty the cart
  delete from public.cart_items where cart_id = v_cart;
  update public.carts set updated_at = now() where id = v_cart;

  return private.order_result(v_order, false);
end;
$$;
revoke all on function private.place_order_core(uuid, uuid, uuid, text, uuid, text, uuid, integer, uuid, jsonb, uuid, uuid, uuid, text, jsonb, text) from public;

-- The storefront entry point: same signature and grants as before.
create or replace function public.place_order(
  p_idempotency_key uuid,
  p_payment_provider text,
  p_delivery_method_id uuid,
  p_expected_total_cents integer,
  p_cart_token uuid default null,
  p_address jsonb default null,
  p_address_id uuid default null,
  p_delivery_slot_id uuid default null,
  p_pickup_location_id uuid default null,
  p_discount_code text default null,
  p_contact jsonb default '{}'::jsonb,
  p_customer_note text default null)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.place_order_core(
    (select auth.uid()), null, null, 'web',
    p_idempotency_key, p_payment_provider, p_delivery_method_id, p_expected_total_cents, p_cart_token,
    p_address, p_address_id, p_delivery_slot_id, p_pickup_location_id, p_discount_code, p_contact, p_customer_note);
$$;

-- Manual / phone orders. Builds a temporary cart from p_items and runs the
-- storefront's place_order logic for the customer (or a guest contact), so the
-- customer's account delivery rules, discounts and stock checks all apply.
-- p_quote_only = true prices the order without placing it (the admin form's
-- preview); the placed order must then match p_expected_total_cents.
create or replace function public.admin_create_order(
  p_items jsonb,
  p_payment_provider text,
  p_delivery_method_id uuid,
  p_idempotency_key uuid default null,
  p_profile_id uuid default null,
  p_contact jsonb default '{}'::jsonb,
  p_address jsonb default null,
  p_address_id uuid default null,
  p_delivery_slot_id uuid default null,
  p_pickup_location_id uuid default null,
  p_discount_code text default null,
  p_customer_note text default null,
  p_expected_total_cents integer default null,
  p_quote_only boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.orders;
  v_cart     uuid;
  v_q        jsonb;
  v_res      jsonb;
  v_expected integer := p_expected_total_cents;
begin
  perform private.require_permission('orders.create');

  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    perform private.checkout_error('cart_empty');
  end if;
  if jsonb_array_length(p_items) > 100
     or exists (select 1 from jsonb_array_elements(p_items) i
                 where coalesce(i ->> 'variant_id', '') !~ '^[0-9a-fA-F-]{36}$'
                    or coalesce(i ->> 'qty', '') !~ '^[0-9]{1,3}$'
                    or (i ->> 'qty')::integer < 1) then
    perform private.checkout_error('invalid_request', '{"field":"items"}');
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) i
              where not exists (select 1 from public.product_variants v where v.id = (i ->> 'variant_id')::uuid)) then
    perform private.checkout_error('invalid_request', '{"field":"items"}');
  end if;
  if p_profile_id is not null and (
       not exists (select 1 from public.profiles p where p.id = p_profile_id)
       or private.is_staff_user(p_profile_id)) then
    perform private.checkout_error('customer_not_found');
  end if;

  if not p_quote_only then
    if p_idempotency_key is null then
      perform private.checkout_error('invalid_request', '{"field":"idempotency_key"}');
    end if;
    perform pg_advisory_xact_lock(hashtextextended('place_order:' || p_idempotency_key::text, 0));
    select * into v_existing from public.orders where idempotency_key = p_idempotency_key;
    if found then
      if exists (select 1 from public.order_events e
                  where e.order_id = v_existing.id and e.type = 'order.placed' and e.actor_id = (select auth.uid())) then
        return private.order_result(v_existing, true);
      end if;
      perform private.checkout_error('idempotency_conflict');
    end if;
  end if;

  insert into public.carts (anonymous_token) values (gen_random_uuid()) returning id into v_cart;
  insert into public.cart_items (cart_id, variant_id, qty)
  select v_cart, (i ->> 'variant_id')::uuid, least(sum((i ->> 'qty')::integer), 999)
    from jsonb_array_elements(p_items) i
   group by 1, 2;

  if p_quote_only or v_expected is null then
    v_q := private.compute_quote(
      v_cart, p_profile_id, private.address_snapshot(p_profile_id, p_address_id, p_address),
      p_delivery_method_id, p_delivery_slot_id, p_pickup_location_id, p_discount_code,
      private.customer_key(p_profile_id, coalesce(p_contact, '{}'::jsonb)));
    if p_quote_only then
      delete from public.carts where id = v_cart;
      return v_q;
    end if;
    v_expected := (v_q ->> 'total_cents')::integer;
  end if;

  v_res := private.place_order_core(
    p_profile_id, v_cart, (select auth.uid()), 'admin',
    p_idempotency_key, p_payment_provider, p_delivery_method_id, v_expected, null,
    p_address, p_address_id, p_delivery_slot_id, p_pickup_location_id, p_discount_code,
    coalesce(p_contact, '{}'::jsonb), p_customer_note);
  delete from public.carts where id = v_cart;

  perform private.write_audit('order.create_manual', 'order', v_res ->> 'order_id', null,
    jsonb_build_object('profile_id', p_profile_id, 'total_cents', v_res -> 'total_cents',
                       'payment_provider', p_payment_provider, 'items', p_items));
  return v_res;
end;
$$;

-- -----------------------------------------------------------------------------
-- Orders: list (keyset), detail, notes
-- -----------------------------------------------------------------------------
-- Filters (all optional): status, payment_status, fulfillment_status,
-- payment_provider, delivery_method_id, profile_id, from / to (dates in the
-- store's timezone, inclusive), q (order number, email, phone, or customer
-- name/email fragment). Cursor: {placed_at, id} of the last row seen.
-- Never OFFSET; every filter has an index ending in (placed_at desc, id desc).
create or replace function public.admin_orders_list(
  p_filters jsonb default '{}'::jsonb,
  p_cursor jsonb default null,
  p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  f        jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit  integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_tz     text := private.store_tz();
  v_prefix text := private.order_prefix();
  v_where  text[] := array['true'];
  v_q      text := nullif(trim(f ->> 'q'), '');
  v_num    bigint;
  v_phone  text;
  v_like   text;
  v_from   timestamptz;
  v_to     timestamptz;
  v_rows   jsonb;
  v_last   jsonb;
begin
  perform private.require_permission('orders.read');

  if nullif(f ->> 'status', '') is not null then
    v_where := v_where || text 'o.status = ($1 ->> ''status'')::public.order_status';
  end if;
  if nullif(f ->> 'payment_status', '') is not null then
    v_where := v_where || text 'o.payment_status = ($1 ->> ''payment_status'')::public.payment_status';
  end if;
  if nullif(f ->> 'fulfillment_status', '') is not null then
    v_where := v_where || text 'o.fulfillment_status = ($1 ->> ''fulfillment_status'')::public.fulfillment_status';
  end if;
  if nullif(f ->> 'payment_provider', '') is not null then
    v_where := v_where || text 'o.payment_provider = ($1 ->> ''payment_provider'')';
  end if;
  if nullif(f ->> 'delivery_method_id', '') is not null then
    v_where := v_where || text 'o.delivery_method_id = ($1 ->> ''delivery_method_id'')::uuid';
  end if;
  if nullif(f ->> 'profile_id', '') is not null then
    v_where := v_where || text 'o.profile_id = ($1 ->> ''profile_id'')::uuid';
  end if;
  if nullif(f ->> 'from', '') is not null then
    v_from := ((f ->> 'from')::date)::timestamp at time zone v_tz;
    v_where := v_where || text 'o.placed_at >= $6';
  end if;
  if nullif(f ->> 'to', '') is not null then
    v_to := ((f ->> 'to')::date + 1)::timestamp at time zone v_tz;
    v_where := v_where || text 'o.placed_at < $7';
  end if;

  if v_q is not null then
    if v_prefix <> '' and upper(v_q) like upper(v_prefix) || '%' then
      v_q := substr(v_q, length(v_prefix) + 1);
    end if;
    if v_q ~ '^#?[0-9]{1,15}$' then
      v_num := ltrim(v_q, '#')::bigint;
      v_where := v_where || text 'o.order_number = $3';
    elsif v_q like '%@%' then
      v_where := v_where || text 'lower(o.contact_email) = lower($2 ->> ''q'')';
    elsif v_q ~ '^\+?[0-9 ().-]{7,20}$' then
      v_phone := '+' || regexp_replace(v_q, '[^0-9]', '', 'g');
      v_where := v_where || text 'o.contact_phone = $4';
    elsif length(v_q) >= 3 then
      v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
      v_where := v_where || text 'o.profile_id in (select p.id from public.profiles p where p.full_name ilike $5 or p.email ilike $5)';
    else
      return jsonb_build_object('rows', '[]'::jsonb, 'next_cursor', null, 'has_more', false);
    end if;
  end if;

  if p_cursor is not null and p_cursor ? 'placed_at' and p_cursor ? 'id' then
    v_where := v_where || text '(o.placed_at, o.id) < (($8 ->> ''placed_at'')::timestamptz, ($8 ->> ''id'')::uuid)';
  end if;

  execute format($q$
    select coalesce(jsonb_agg(to_jsonb(r) order by r.placed_at desc, r.id desc), '[]'::jsonb)
      from (
        select o.id, o.order_number, %L || o.order_number as display_number, o.placed_at,
               o.status, o.payment_status, o.fulfillment_status, o.payment_provider,
               o.total_cents, o.refunded_cents, o.currency, o.contact_email, o.contact_phone, o.profile_id,
               coalesce(nullif(p.full_name, ''), o.shipping_address ->> 'full_name') as customer_name,
               o.delivery_method_snapshot ->> 'name' as delivery_method,
               o.delivery_method_snapshot ->> 'type' as delivery_type
          from public.orders o
          left join public.profiles p on p.id = o.profile_id
         where %s
         order by o.placed_at desc, o.id desc
         limit %s) r
    $q$, v_prefix, array_to_string(v_where, ' and '), v_limit + 1)
  into v_rows
  using f, jsonb_build_object('q', v_q), v_num, v_phone, v_like, v_from, v_to, p_cursor;

  if jsonb_array_length(v_rows) > v_limit then
    v_rows := v_rows - v_limit;
    v_last := v_rows -> (v_limit - 1);
    return jsonb_build_object('rows', v_rows, 'has_more', true,
      'next_cursor', jsonb_build_object('placed_at', v_last -> 'placed_at', 'id', v_last -> 'id'));
  end if;
  return jsonb_build_object('rows', v_rows, 'has_more', false, 'next_cursor', null);
end;
$$;

create or replace function public.admin_order_detail(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
begin
  perform private.require_permission('orders.read');
  select * into o from public.orders where id = p_order_id;
  if not found then
    perform private.checkout_error('not_found');
  end if;
  return jsonb_build_object(
    'order', (to_jsonb(o) - 'access_token' - 'checkout_token' - 'idempotency_key')
             || jsonb_build_object('display_number', private.order_prefix() || o.order_number),
    -- Shown to staff who can take payment for the order (pay link for phone orders).
    'pay_token', case when o.payment_status in ('pending', 'failed') and o.status = 'pending'
                       and private.has_permission('orders.create') then o.access_token end,
    'items', coalesce((
      select jsonb_agg(to_jsonb(oi) order by oi.created_at, oi.id) from public.order_items oi where oi.order_id = o.id), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'type', e.type, 'payload', e.payload, 'is_public', e.is_public,
                                          'actor_id', e.actor_id, 'actor_email', u.email, 'created_at', e.created_at)
                       order by e.created_at, e.id)
        from public.order_events e left join auth.users u on u.id = e.actor_id
       where e.order_id = o.id), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(to_jsonb(pm) - 'raw' order by pm.created_at) from public.payments pm where pm.order_id = o.id), '[]'::jsonb),
    'refunds', coalesce((
      select jsonb_agg(to_jsonb(r) || jsonb_build_object('created_by_email', u.email) order by r.created_at)
        from public.refunds r left join auth.users u on u.id = r.created_by
       where r.order_id = o.id), '[]'::jsonb),
    'reservations', coalesce((
      select jsonb_agg(jsonb_build_object('variant_id', ir.variant_id, 'location', l.name, 'qty', ir.qty, 'expires_at', ir.expires_at)
                       order by ir.variant_id, l.name)
        from public.inventory_reservations ir join public.inventory_locations l on l.id = ir.location_id
       where ir.order_id = o.id), '[]'::jsonb),
    'customer', (
      select jsonb_build_object('id', p.id, 'full_name', p.full_name, 'email', p.email, 'phone', p.phone, 'status', p.status,
                                'orders_count', s.cnt, 'lifetime_value_cents', s.ltv)
        from public.profiles p
        cross join lateral (
          select count(*) filter (where x.status <> 'cancelled') as cnt,
                 coalesce(sum(x.total_cents - x.refunded_cents) filter (where x.status <> 'cancelled'), 0) as ltv
            from public.orders x where x.profile_id = p.id) s
       where p.id = o.profile_id));
end;
$$;

create or replace function public.admin_add_order_note(p_order_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_id   uuid;
begin
  perform private.require_permission('orders.edit');
  if v_note is null or length(v_note) > 2000 then
    perform private.checkout_error('invalid_request', '{"field":"note"}');
  end if;
  if not exists (select 1 from public.orders where id = p_order_id) then
    perform private.checkout_error('not_found');
  end if;
  insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
  values (p_order_id, 'note.added', jsonb_build_object('note', v_note), false, (select auth.uid()),
          left(private.request_header('x-request-id'), 100))
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end;
$$;

-- -----------------------------------------------------------------------------
-- Orders: status changes (single or bulk)
-- -----------------------------------------------------------------------------
-- Shipping / handing over an order turns its stock reservations into real
-- stock movements (on_hand and reserved both go down).
create or replace function private.consume_reservations(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in
    select variant_id, location_id, sum(qty)::integer as qty
      from public.inventory_reservations where order_id = p_order_id
     group by variant_id, location_id
     order by variant_id, location_id
  loop
    update public.inventory_levels
       set on_hand = greatest(on_hand - r.qty, 0), reserved = greatest(reserved - r.qty, 0)
     where variant_id = r.variant_id and location_id = r.location_id;
  end loop;
  delete from public.inventory_reservations where order_id = p_order_id;
end;
$$;
revoke all on function private.consume_reservations(uuid) from public;

-- p_field: 'status' (orders.edit) or 'fulfillment_status' (orders.fulfil).
-- Cancelling has its own function. Orders that can't move are skipped and
-- reported, the rest are updated. Up to 500 orders per call; bigger batches
-- are a background job (Phase 6).
create or replace function public.admin_update_order_status(p_order_ids uuid[], p_field text, p_to text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o         public.orders;
  v_reason  text;
  v_type    text;
  v_from    text;
  v_updated jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_rid     text := left(private.request_header('x-request-id'), 100);
begin
  if p_field = 'status' then
    perform private.require_permission('orders.edit');
    if p_to is null or p_to not in ('confirmed', 'processing', 'completed') then
      perform private.checkout_error('invalid_request', '{"field":"to"}');
    end if;
  elsif p_field = 'fulfillment_status' then
    perform private.require_permission('orders.fulfil');
    if p_to is null or p_to not in ('unfulfilled', 'packed', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up') then
      perform private.checkout_error('invalid_request', '{"field":"to"}');
    end if;
  else
    perform private.checkout_error('invalid_request', '{"field":"field"}');
  end if;
  if coalesce(cardinality(p_order_ids), 0) = 0 then
    perform private.checkout_error('invalid_request', '{"field":"order_ids"}');
  end if;
  if cardinality(p_order_ids) > 500 then
    perform private.checkout_error('too_many', '{"max":500}');
  end if;

  for o in select * from public.orders where id = any(p_order_ids) order by id for update loop
    v_reason := null;
    v_type := o.delivery_method_snapshot ->> 'type';
    if p_field = 'status' then
      v_from := o.status::text;
      if not private.order_transition_ok('status', v_from, p_to) then
        v_reason := 'invalid_transition';
      elsif p_to = 'confirmed' and not (o.payment_provider = 'cod' or o.payment_status in ('paid', 'authorized')) then
        v_reason := 'awaiting_payment';
      elsif p_to = 'completed' and o.fulfillment_status not in ('delivered', 'picked_up') then
        v_reason := 'not_fulfilled';
      end if;
    else
      v_from := o.fulfillment_status::text;
      if o.status not in ('confirmed', 'processing') then
        v_reason := 'order_not_confirmed';
      elsif not private.order_transition_ok('fulfillment_status', v_from, p_to) then
        v_reason := 'invalid_transition';
      elsif p_to in ('ready_for_pickup', 'picked_up') and v_type is distinct from 'pickup' then
        v_reason := 'not_pickup';
      elsif p_to in ('shipped', 'delivered') and v_type = 'pickup' then
        v_reason := 'pickup_order';
      end if;
    end if;
    if v_reason is not null then
      v_skipped := v_skipped || jsonb_build_object('id', o.id, 'order_number', o.order_number, 'reason', v_reason);
      continue;
    end if;

    if p_field = 'status' then
      update public.orders set status = p_to::public.order_status where id = o.id;
    else
      if p_to in ('shipped', 'picked_up') then
        perform private.consume_reservations(o.id);
      end if;
      update public.orders
         set fulfillment_status = p_to::public.fulfillment_status,
             status = (case when p_to in ('delivered', 'picked_up') then 'completed'
                            when p_to in ('packed', 'shipped', 'ready_for_pickup') and status = 'confirmed' then 'processing'
                            else status::text end)::public.order_status,
             -- Cash on Delivery is collected on hand-over.
             payment_status = (case when p_to in ('delivered', 'picked_up') and payment_provider = 'cod' and payment_status = 'pending'
                                    then 'paid' else payment_status::text end)::public.payment_status
       where id = o.id;
      if p_to in ('delivered', 'picked_up') and o.payment_provider = 'cod' and o.payment_status = 'pending' then
        update public.payments set status = 'succeeded' where order_id = o.id and status = 'pending';
        insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
        values (o.id, 'payment.collected', jsonb_build_object('amount_cents', o.total_cents, 'provider', 'cod'),
                true, (select auth.uid()), v_rid);
      end if;
    end if;

    insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
    values (o.id, case p_field when 'status' then 'order.status_changed' else 'order.fulfillment_changed' end,
            jsonb_build_object('from', v_from, 'to', p_to), true, (select auth.uid()), v_rid);
    perform private.write_audit('order.' || p_field, 'order', o.id::text,
      jsonb_build_object(p_field, v_from), jsonb_build_object(p_field, p_to));
    v_updated := v_updated || to_jsonb(o.id);
  end loop;

  v_skipped := v_skipped || coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'reason', 'not_found'))
      from unnest(p_order_ids) as x(id)
     where not exists (select 1 from public.orders where id = x.id)), '[]'::jsonb);
  return jsonb_build_object('updated', v_updated, 'skipped', v_skipped);
end;
$$;

-- Cancel before fulfilment; stock, slot and discount usage are released by
-- the same routine the storefront's expiry uses. Paid orders stay "paid": the
-- caller is told how much is refundable and refunds explicitly.
create or replace function public.admin_cancel_order(p_order_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o        public.orders;
  v_after  public.orders;
  v_reason text := coalesce(left(nullif(trim(coalesce(p_reason, '')), ''), 500), 'Cancelled by staff');
begin
  perform private.require_permission('orders.cancel');
  select * into o from public.orders where id = p_order_id for update;
  if not found then
    perform private.checkout_error('not_found');
  end if;
  if o.status in ('cancelled', 'completed') or o.fulfillment_status not in ('unfulfilled', 'packed', 'ready_for_pickup') then
    perform private.checkout_error('not_cancellable',
      jsonb_build_object('status', o.status, 'fulfillment_status', o.fulfillment_status));
  end if;
  if not private.cancel_order_internal(o.id, v_reason, (select auth.uid())) then
    perform private.checkout_error('not_cancellable');
  end if;
  select * into v_after from public.orders where id = o.id;
  perform private.write_audit('order.cancel', 'order', o.id::text,
    jsonb_build_object('status', o.status, 'payment_status', o.payment_status, 'fulfillment_status', o.fulfillment_status),
    jsonb_build_object('status', v_after.status, 'payment_status', v_after.payment_status, 'reason', v_reason));
  return jsonb_build_object(
    'cancelled', true,
    'payment_provider', o.payment_provider,
    'previous_payment_status', o.payment_status,
    'payment_status', v_after.payment_status,
    'provider_ref', (select pm.provider_ref from public.payments pm where pm.order_id = o.id order by pm.created_at desc limit 1),
    'refundable_cents', case when v_after.payment_status in ('paid', 'partially_refunded')
                             then v_after.total_cents - v_after.refunded_cents else 0 end);
end;
$$;

-- -----------------------------------------------------------------------------
-- Refunds (partial and full)
-- -----------------------------------------------------------------------------
-- 1. admin_refund_create reserves the amount on the order (refunded_cents) and
--    the item quantities (refunded_qty) under the order lock, so concurrent
--    refunds can never exceed what was paid.
-- 2. Manual payments (Cash on Delivery) are refunded by staff in person: the
--    refund is recorded as succeeded straight away.
--    Card refunds stay "pending"; the admin server action calls the provider
--    (idempotency key refund-<id>) and then admin_refund_finalize.
-- 3. On success the payment status moves to partially_refunded / refunded and
--    stock comes back: unshipped items release their reservation, shipped
--    items are restocked (if asked) with an inventory adjustment. On failure
--    the reserved amount and quantities are given back.
create or replace function private.refund_finalize(p_refund_id uuid, p_status text, p_provider_ref text)
returns public.refunds
language plpgsql
security definer
set search_path = ''
as $$
declare
  r      public.refunds;
  o      public.orders;
  it     record;
  res    record;
  v_left integer;
  v_take integer;
  v_loc  uuid;
  v_rid  text := left(private.request_header('x-request-id'), 100);
begin
  select * into r from public.refunds where id = p_refund_id;
  if not found then
    perform private.checkout_error('not_found');
  end if;
  -- Lock order first, then refund (same order as admin_refund_create).
  select * into o from public.orders where id = r.order_id for update;
  select * into r from public.refunds where id = p_refund_id for update;
  if r.status <> 'pending' then
    return r;
  end if;

  if p_status = 'succeeded' then
    update public.refunds set status = 'succeeded', provider_ref = coalesce(p_provider_ref, provider_ref)
     where id = r.id returning * into r;
    update public.orders
       set payment_status = (case when refunded_cents >= total_cents then 'refunded' else 'partially_refunded' end)::public.payment_status
     where id = o.id;
    update public.payments
       set status = (case when (select x.refunded_cents >= x.total_cents from public.orders x where x.id = o.id)
                          then 'refunded' else 'partially_refunded' end)::public.payment_record_status
     where id = r.payment_id;

    for it in
      select (i ->> 'variant_id')::uuid as variant_id, sum((i ->> 'qty')::integer)::integer as qty
        from jsonb_array_elements(r.items) i
       where i ->> 'variant_id' is not null
       group by 1 order by 1
    loop
      v_left := it.qty;
      -- Items not shipped yet: give the reservation back.
      for res in
        select * from public.inventory_reservations
         where order_id = o.id and variant_id = it.variant_id
         order by location_id, id
           for update
      loop
        exit when v_left = 0;
        v_take := least(v_left, res.qty);
        update public.inventory_levels set reserved = greatest(reserved - v_take, 0)
         where variant_id = res.variant_id and location_id = res.location_id;
        if v_take = res.qty then
          delete from public.inventory_reservations where id = res.id;
        else
          update public.inventory_reservations set qty = qty - v_take where id = res.id;
        end if;
        v_left := v_left - v_take;
      end loop;
      -- Items already shipped: back on the shelf at the first active location.
      if v_left > 0 and r.restock then
        select l.id into v_loc from public.inventory_locations l where l.is_active order by l.code limit 1;
        if v_loc is not null then
          insert into public.inventory_levels (variant_id, location_id, on_hand, reserved)
          values (it.variant_id, v_loc, v_left, 0)
          on conflict (variant_id, location_id) do update set on_hand = public.inventory_levels.on_hand + excluded.on_hand;
          insert into public.inventory_adjustments (variant_id, location_id, delta, reason, reason_code, actor_id)
          values (it.variant_id, v_loc, v_left, 'Refund on order ' || private.order_prefix() || o.order_number, 'returned',
                  coalesce((select auth.uid()), r.created_by));
        end if;
      end if;
    end loop;

    insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
    values (o.id, 'refund.succeeded', jsonb_build_object('refund_id', r.id, 'amount_cents', r.amount_cents), true,
            coalesce((select auth.uid()), r.created_by), v_rid);
  elsif p_status = 'failed' then
    update public.refunds set status = 'failed', provider_ref = coalesce(p_provider_ref, provider_ref)
     where id = r.id returning * into r;
    update public.orders set refunded_cents = greatest(refunded_cents - r.amount_cents, 0) where id = o.id;
    update public.order_items oi set refunded_qty = greatest(oi.refunded_qty - x.qty, 0)
      from (select (i ->> 'order_item_id')::uuid as id, sum((i ->> 'qty')::integer)::integer as qty
              from jsonb_array_elements(r.items) i group by 1) x
     where oi.id = x.id;
    insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
    values (o.id, 'refund.failed', jsonb_build_object('refund_id', r.id, 'amount_cents', r.amount_cents), false,
            coalesce((select auth.uid()), r.created_by), v_rid);
  else
    perform private.checkout_error('invalid_request', '{"field":"status"}');
  end if;
  return r;
end;
$$;
revoke all on function private.refund_finalize(uuid, text, text) from public;

create or replace function public.admin_refund_create(
  p_order_id uuid,
  p_amount_cents integer,
  p_reason text,
  p_idempotency_key uuid,
  p_items jsonb default '[]'::jsonb,
  p_restock boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o        public.orders;
  r        public.refunds;
  pm       public.payments;
  v_reason text := left(nullif(trim(coalesce(p_reason, '')), ''), 500);
  v_items  jsonb;
  v_bad    boolean;
begin
  perform private.require_permission('orders.refund');
  if p_idempotency_key is null then
    perform private.checkout_error('invalid_request', '{"field":"idempotency_key"}');
  end if;

  select * into o from public.orders where id = p_order_id for update;
  if not found then
    perform private.checkout_error('not_found');
  end if;

  select * into r from public.refunds where idempotency_key = p_idempotency_key;
  if found then
    if r.order_id <> o.id then
      perform private.checkout_error('idempotency_conflict');
    end if;
    select * into pm from public.payments where id = r.payment_id;
    return jsonb_build_object('refund', to_jsonb(r), 'replayed', true, 'provider', pm.provider, 'provider_ref', pm.provider_ref);
  end if;

  if o.payment_status not in ('paid', 'partially_refunded') then
    perform private.checkout_error('not_refundable', jsonb_build_object('payment_status', o.payment_status));
  end if;
  if v_reason is null then
    perform private.checkout_error('reason_required');
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > o.total_cents - o.refunded_cents then
    perform private.checkout_error('invalid_amount', jsonb_build_object('max_cents', o.total_cents - o.refunded_cents));
  end if;

  select pm2.* into pm from public.payments pm2
   where pm2.order_id = o.id and pm2.status in ('succeeded', 'partially_refunded')
   order by pm2.created_at desc limit 1;
  if not found then
    perform private.checkout_error('not_refundable', '{"reason":"no_captured_payment"}');
  end if;

  -- Items: [{order_item_id, qty}], each within what is left to refund.
  if jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array' then
    perform private.checkout_error('invalid_items');
  end if;
  with req as (
    select (i ->> 'order_item_id')::uuid as id, sum((i ->> 'qty')::integer)::integer as qty
      from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) i
     group by 1
  )
  select exists (
           select 1 from req left join public.order_items oi on oi.id = req.id and oi.order_id = o.id
            where oi.id is null or req.qty is null or req.qty < 1 or req.qty > oi.qty - oi.refunded_qty),
         coalesce((select jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'variant_id', oi.variant_id,
                                                      'sku', oi.sku, 'qty', req.qty) order by oi.id)
                     from req join public.order_items oi on oi.id = req.id), '[]'::jsonb)
    into v_bad, v_items;
  if v_bad then
    perform private.checkout_error('invalid_items');
  end if;

  update public.order_items oi set refunded_qty = oi.refunded_qty + (x ->> 'qty')::integer
    from jsonb_array_elements(v_items) x
   where oi.id = (x ->> 'order_item_id')::uuid;
  update public.orders set refunded_cents = refunded_cents + p_amount_cents where id = o.id;

  insert into public.refunds (order_id, payment_id, amount_cents, reason, items, restock, status, created_by, idempotency_key)
  values (o.id, pm.id, p_amount_cents, v_reason, v_items, coalesce(p_restock, true), 'pending', (select auth.uid()), p_idempotency_key)
  returning * into r;

  insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
  values (o.id, 'refund.requested', jsonb_build_object('refund_id', r.id, 'amount_cents', p_amount_cents, 'reason', v_reason),
          false, (select auth.uid()), left(private.request_header('x-request-id'), 100));

  if pm.provider <> 'stripe' then
    r := private.refund_finalize(r.id, 'succeeded', null);
  end if;

  return jsonb_build_object('refund', to_jsonb(r), 'replayed', false, 'provider', pm.provider, 'provider_ref', pm.provider_ref);
end;
$$;

create or replace function public.admin_refund_finalize(p_refund_id uuid, p_status text, p_provider_ref text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_permission('orders.refund');
  if p_status not in ('succeeded', 'failed') then
    perform private.checkout_error('invalid_request', '{"field":"status"}');
  end if;
  return to_jsonb(private.refund_finalize(p_refund_id, p_status, left(p_provider_ref, 200)));
end;
$$;

-- -----------------------------------------------------------------------------
-- Orders: edit address / delivery before fulfilment
-- -----------------------------------------------------------------------------
create or replace function public.admin_update_order_address(p_order_id uuid, p_kind text, p_address jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o      public.orders;
  v_addr jsonb := private.address_snapshot(null, null, p_address);
begin
  perform private.require_permission('orders.edit');
  if p_kind not in ('shipping', 'billing') then
    perform private.checkout_error('invalid_request', '{"field":"kind"}');
  end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then
    perform private.checkout_error('not_found');
  end if;
  if o.status in ('cancelled', 'completed') or o.fulfillment_status not in ('unfulfilled', 'packed') then
    perform private.checkout_error('not_editable');
  end if;
  if not private.address_is_complete(v_addr) then
    perform private.checkout_error('invalid_address');
  end if;
  if p_kind = 'shipping' and o.delivery_method_snapshot ->> 'type' = 'pickup' then
    perform private.checkout_error('pickup_order');
  end if;

  if p_kind = 'shipping' then
    update public.orders set shipping_address = v_addr where id = o.id;
  else
    update public.orders set billing_address = v_addr where id = o.id;
  end if;
  insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
  values (o.id, 'order.address_changed', jsonb_build_object('kind', p_kind), true, (select auth.uid()),
          left(private.request_header('x-request-id'), 100));
  perform private.write_audit('order.address', 'order', o.id::text,
    jsonb_build_object(p_kind || '_address', case p_kind when 'shipping' then o.shipping_address else o.billing_address end),
    jsonb_build_object(p_kind || '_address', v_addr));
  return v_addr;
end;
$$;

-- Staff can move an order to another delivery method / slot / pickup point
-- before fulfilment. The order is not re-priced (the customer already paid the
-- original fee); the change is recorded in the timeline and audit log.
create or replace function public.admin_update_order_delivery(
  p_order_id uuid, p_delivery_method_id uuid, p_delivery_slot_id uuid default null, p_pickup_location_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o        public.orders;
  m        public.delivery_methods;
  s        public.delivery_slots;
  pl       public.pickup_locations;
  v_snap   jsonb;
  v_ship   jsonb;
begin
  perform private.require_permission('orders.edit');
  select * into o from public.orders where id = p_order_id for update;
  if not found then
    perform private.checkout_error('not_found');
  end if;
  if o.status in ('cancelled', 'completed') or o.fulfillment_status not in ('unfulfilled', 'packed') then
    perform private.checkout_error('not_editable');
  end if;
  select * into m from public.delivery_methods where id = p_delivery_method_id and is_active;
  if not found then
    perform private.checkout_error('delivery_unavailable');
  end if;

  if m.type = 'scheduled' then
    select * into s from public.delivery_slots
     where id = p_delivery_slot_id and method_id = m.id and date >= (now() at time zone private.store_tz())::date;
    if not found then
      perform private.checkout_error('slot_unavailable');
    end if;
  end if;
  if m.type = 'pickup' then
    select * into pl from public.pickup_locations
     where id = p_pickup_location_id and is_active and (method_id is null or method_id = m.id);
    if not found then
      perform private.checkout_error('pickup_location_required');
    end if;
  end if;

  -- Slots: give back the old one, book the new one (capacity-checked).
  if o.delivery_slot_id is not null and o.delivery_slot_id is distinct from s.id then
    update public.delivery_slots set booked = booked - 1 where id = o.delivery_slot_id and booked > 0;
  end if;
  if s.id is not null and s.id is distinct from o.delivery_slot_id then
    update public.delivery_slots set booked = booked + 1 where id = s.id and booked < capacity;
    if not found then
      perform private.checkout_error('slot_full');
    end if;
  end if;

  v_snap := o.delivery_method_snapshot || jsonb_build_object(
    'code', m.code, 'name', m.name, 'type', m.type,
    'eta_min_days', m.eta_min_days, 'eta_max_days', m.eta_max_days,
    'slot', case when s.id is not null then jsonb_build_object('id', s.id, 'date', s.date, 'start_time', s.start_time, 'end_time', s.end_time) end,
    'pickup_location', case when pl.id is not null then jsonb_build_object('id', pl.id, 'name', pl.name, 'address', pl.address, 'hours', pl.hours) end);
  v_ship := case
    when pl.id is not null then pl.address || jsonb_build_object('full_name', o.billing_address ->> 'full_name', 'pickup_location', pl.name)
    when o.delivery_method_snapshot ->> 'type' = 'pickup' then o.billing_address
    else o.shipping_address end;

  update public.orders
     set delivery_method_id = m.id, delivery_method_snapshot = v_snap,
         delivery_slot_id = s.id, pickup_location_id = pl.id, shipping_address = v_ship
   where id = o.id;
  insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
  values (o.id, 'order.delivery_changed',
          jsonb_build_object('from', o.delivery_method_snapshot ->> 'name', 'to', m.name), true, (select auth.uid()),
          left(private.request_header('x-request-id'), 100));
  perform private.write_audit('order.delivery', 'order', o.id::text,
    jsonb_build_object('delivery_method_snapshot', o.delivery_method_snapshot, 'shipping_address', o.shipping_address),
    jsonb_build_object('delivery_method_snapshot', v_snap, 'shipping_address', v_ship));
  return v_snap;
end;
$$;

-- -----------------------------------------------------------------------------
-- Customers
-- -----------------------------------------------------------------------------
-- Filters: q (name/email fragment, exact phone), status, group_id, tag.
-- Cursor: {created_at, id}. Staff accounts are never listed as customers.
create or replace function public.admin_customers_list(
  p_filters jsonb default '{}'::jsonb,
  p_cursor jsonb default null,
  p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  f       jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_where text[] := array['not exists (select 1 from public.staff_members sm where sm.user_id = p.id)'];
  v_q     text := nullif(trim(f ->> 'q'), '');
  v_phone text;
  v_like  text;
  v_rows  jsonb;
  v_last  jsonb;
begin
  perform private.require_permission('customers.read');

  if nullif(f ->> 'status', '') is not null then
    v_where := v_where || text 'p.status = ($1 ->> ''status'')::public.profile_status';
  end if;
  if nullif(f ->> 'group_id', '') is not null then
    v_where := v_where || text 'p.customer_group_id = ($1 ->> ''group_id'')::uuid';
  end if;
  if nullif(f ->> 'tag', '') is not null then
    v_where := v_where || text 'exists (select 1 from public.customer_internal ci2 where ci2.profile_id = p.id and ci2.tags @> array[$1 ->> ''tag''])';
  end if;
  if v_q is not null then
    if v_q ~ '^\+?[0-9 ().-]{7,20}$' then
      v_phone := '+' || regexp_replace(v_q, '[^0-9]', '', 'g');
      v_where := v_where || text 'p.phone = $2';
    elsif length(v_q) >= 2 then
      v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
      v_where := v_where || text '(p.full_name ilike $3 or p.email ilike $3)';
    end if;
  end if;
  if p_cursor is not null and p_cursor ? 'created_at' and p_cursor ? 'id' then
    v_where := v_where || text '(p.created_at, p.id) < (($4 ->> ''created_at'')::timestamptz, ($4 ->> ''id'')::uuid)';
  end if;

  execute format($q$
    select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc, r.id desc), '[]'::jsonb)
      from (
        select p.id, p.full_name, p.email, p.email_verified, p.phone, p.phone_verified, p.status, p.created_at,
               p.customer_group_id, g.name as group_name, coalesce(ci.tags, '{}') as tags,
               s.orders_count, s.lifetime_value_cents, s.last_order_at
          from public.profiles p
          left join public.customer_groups g on g.id = p.customer_group_id
          left join public.customer_internal ci on ci.profile_id = p.id
          cross join lateral (
            select (count(*) filter (where o.status <> 'cancelled'))::integer as orders_count,
                   coalesce(sum(o.total_cents - o.refunded_cents) filter (where o.status <> 'cancelled'), 0)::bigint as lifetime_value_cents,
                   max(o.placed_at) as last_order_at
              from public.orders o where o.profile_id = p.id) s
         where %s
         order by p.created_at desc, p.id desc
         limit %s) r
    $q$, array_to_string(v_where, ' and '), v_limit + 1)
  into v_rows
  using f, v_phone, v_like, p_cursor;

  if jsonb_array_length(v_rows) > v_limit then
    v_rows := v_rows - v_limit;
    v_last := v_rows -> (v_limit - 1);
    return jsonb_build_object('rows', v_rows, 'has_more', true,
      'next_cursor', jsonb_build_object('created_at', v_last -> 'created_at', 'id', v_last -> 'id'));
  end if;
  return jsonb_build_object('rows', v_rows, 'has_more', false, 'next_cursor', null);
end;
$$;

create or replace function public.admin_customer_detail(p_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.profiles;
  u auth.users;
begin
  perform private.require_permission('customers.read');
  select * into p from public.profiles where id = p_profile_id;
  if not found then
    perform private.checkout_error('not_found');
  end if;
  select * into u from auth.users where id = p.id;
  return jsonb_build_object(
    'profile', to_jsonb(p),
    'is_staff', private.is_staff_user(p.id),
    'auth', jsonb_build_object(
      'email', u.email,
      'email_confirmed_at', u.email_confirmed_at,
      'phone', u.phone,
      'phone_confirmed_at', u.phone_confirmed_at,
      'last_sign_in_at', u.last_sign_in_at,
      'banned_until', u.banned_until,
      'created_at', u.created_at,
      'providers', coalesce((select jsonb_agg(distinct i.provider) from auth.identities i where i.user_id = p.id), '[]'::jsonb),
      'active_sessions', (select count(*) from auth.sessions s where s.user_id = p.id)),
    'group', (select to_jsonb(g) from public.customer_groups g where g.id = p.customer_group_id),
    'internal', coalesce((select jsonb_build_object('tags', ci.tags, 'notes', ci.notes, 'updated_at', ci.updated_at)
                            from public.customer_internal ci where ci.profile_id = p.id),
                         jsonb_build_object('tags', '[]'::jsonb, 'notes', '')),
    'account_delivery', (select to_jsonb(a) from public.account_delivery_settings a where a.profile_id = p.id),
    'addresses', coalesce((select jsonb_agg(to_jsonb(ad) order by ad.is_default desc, ad.created_at)
                             from public.addresses ad where ad.profile_id = p.id), '[]'::jsonb),
    'stats', (
      select jsonb_build_object(
               'orders_count', count(*) filter (where o.status <> 'cancelled'),
               'lifetime_value_cents', coalesce(sum(o.total_cents - o.refunded_cents) filter (where o.status <> 'cancelled'), 0),
               'aov_cents', coalesce(round(avg(o.total_cents) filter (where o.status <> 'cancelled')), 0),
               'cancelled_count', count(*) filter (where o.status = 'cancelled'),
               'first_order_at', min(o.placed_at),
               'last_order_at', max(o.placed_at))
        from public.orders o where o.profile_id = p.id));
end;
$$;

-- Ends every session of the user (refresh tokens go with them); the access
-- token they hold expires within its lifetime and can't be refreshed.
create or replace function private.revoke_sessions(p_user uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from auth.refresh_tokens where user_id = p_user::text;
  delete from auth.sessions where user_id = p_user;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function private.revoke_sessions(uuid) from public;

-- Block / unblock. A blocked customer can't sign in or refresh (the auth hook
-- refuses tokens) and can't place orders (place_order checks status); their
-- sessions are revoked immediately.
create or replace function public.admin_set_customer_status(p_profile_id uuid, p_status text, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  p        public.profiles;
  v_reason text := left(nullif(trim(coalesce(p_reason, '')), ''), 500);
  v_count  integer := 0;
begin
  perform private.require_permission('customers.block');
  if p_status not in ('active', 'blocked') then
    perform private.checkout_error('invalid_request', '{"field":"status"}');
  end if;
  select * into p from public.profiles where id = p_profile_id for update;
  if not found then
    perform private.checkout_error('not_found');
  end if;
  if private.is_staff_user(p.id) then
    perform private.checkout_error('staff_account');
  end if;
  if p_status = 'blocked' and v_reason is null then
    perform private.checkout_error('reason_required');
  end if;
  if p.status::text = p_status then
    return jsonb_build_object('status', p.status, 'changed', false);
  end if;

  update public.profiles set status = p_status::public.profile_status where id = p.id;
  if p_status = 'blocked' then
    v_count := private.revoke_sessions(p.id);
  end if;
  perform private.write_audit(case p_status when 'blocked' then 'customer.block' else 'customer.unblock' end,
    'profile', p.id::text, jsonb_build_object('status', p.status),
    jsonb_build_object('status', p_status, 'reason', v_reason, 'sessions_revoked', v_count));
  return jsonb_build_object('status', p_status, 'changed', true, 'sessions_revoked', v_count);
end;
$$;

create or replace function public.admin_force_logout(p_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform private.require_permission('customers.block');
  if not exists (select 1 from public.profiles where id = p_profile_id) then
    perform private.checkout_error('not_found');
  end if;
  if private.is_staff_user(p_profile_id) then
    perform private.checkout_error('staff_account');
  end if;
  v_count := private.revoke_sessions(p_profile_id);
  perform private.write_audit('customer.force_logout', 'profile', p_profile_id::text, null,
    jsonb_build_object('sessions_revoked', v_count));
  return jsonb_build_object('sessions_revoked', v_count);
end;
$$;

-- Account delivery settings (spec section 6) for one customer or many.
-- p_target: {"profile_ids": [...]} | {"tag": "..."} | {"group_id": "..."}
-- p_settings: {allowed_method_ids, default_method_id, fee_override_cents,
--              free_shipping, cod_allowed, notes}; null removes the settings
--              (the customer falls back to group and store rules).
-- Up to 5000 customers per call; larger batches are a background job (Phase 6).
create or replace function public.admin_apply_account_delivery(p_target jsonb, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t         jsonb := coalesce(p_target, '{}'::jsonb);
  s         jsonb := nullif(p_settings, 'null'::jsonb);
  v_ids     uuid[];
  v_allowed uuid[];
  v_default uuid;
  v_fee     integer;
  v_count   integer;
begin
  perform private.require_permission('customers.edit_delivery');

  if jsonb_typeof(t -> 'profile_ids') = 'array' then
    if jsonb_array_length(t -> 'profile_ids') = 0
       or exists (select 1 from jsonb_array_elements_text(t -> 'profile_ids') x where x !~ '^[0-9a-fA-F-]{36}$') then
      perform private.checkout_error('invalid_request', '{"field":"profile_ids"}');
    end if;
    select array_agg(p.id) into v_ids from public.profiles p
     where p.id in (select x::uuid from jsonb_array_elements_text(t -> 'profile_ids') x)
       and not private.is_staff_user(p.id);
  elsif nullif(t ->> 'tag', '') is not null then
    select array_agg(ci.profile_id) into v_ids from public.customer_internal ci
     where ci.tags @> array[t ->> 'tag'] and not private.is_staff_user(ci.profile_id);
  elsif coalesce(t ->> 'group_id', '') ~ '^[0-9a-fA-F-]{36}$' then
    select array_agg(p.id) into v_ids from public.profiles p
     where p.customer_group_id = (t ->> 'group_id')::uuid and not private.is_staff_user(p.id);
  else
    perform private.checkout_error('invalid_request', '{"field":"target"}');
  end if;
  v_ids := coalesce(v_ids, '{}');
  if cardinality(v_ids) > 5000 then
    perform private.checkout_error('too_many', jsonb_build_object('max', 5000, 'count', cardinality(v_ids)));
  end if;

  if s is null then
    delete from public.account_delivery_settings where profile_id = any(v_ids);
    get diagnostics v_count = row_count;
  else
    if jsonb_typeof(s) <> 'object' then
      perform private.checkout_error('invalid_request', '{"field":"settings"}');
    end if;
    if jsonb_typeof(s -> 'allowed_method_ids') = 'array' then
      select array_agg(x::uuid) into v_allowed from jsonb_array_elements_text(s -> 'allowed_method_ids') x
       where x ~ '^[0-9a-fA-F-]{36}$';
      if coalesce(cardinality(v_allowed), 0) <> jsonb_array_length(s -> 'allowed_method_ids')
         or cardinality(v_allowed) = 0
         or exists (select 1 from unnest(v_allowed) a where not exists (select 1 from public.delivery_methods m where m.id = a)) then
        perform private.checkout_error('invalid_request', '{"field":"allowed_method_ids"}');
      end if;
    end if;
    if nullif(s ->> 'default_method_id', '') is not null then
      if (s ->> 'default_method_id') !~ '^[0-9a-fA-F-]{36}$'
         or not exists (select 1 from public.delivery_methods m where m.id = (s ->> 'default_method_id')::uuid) then
        perform private.checkout_error('invalid_request', '{"field":"default_method_id"}');
      end if;
      v_default := (s ->> 'default_method_id')::uuid;
      if v_allowed is not null and not (v_default = any(v_allowed)) then
        perform private.checkout_error('invalid_request', '{"field":"default_method_id","reason":"not_allowed"}');
      end if;
    end if;
    if nullif(s ->> 'fee_override_cents', '') is not null then
      if (s ->> 'fee_override_cents') !~ '^[0-9]{1,7}$' then
        perform private.checkout_error('invalid_request', '{"field":"fee_override_cents"}');
      end if;
      v_fee := (s ->> 'fee_override_cents')::integer;
    end if;
    if length(coalesce(s ->> 'notes', '')) > 2000 then
      perform private.checkout_error('invalid_request', '{"field":"notes"}');
    end if;

    insert into public.account_delivery_settings as a
      (profile_id, allowed_method_ids, default_method_id, fee_override_cents, free_shipping, cod_allowed, notes, updated_by)
    select x, v_allowed, v_default, v_fee, coalesce((s ->> 'free_shipping')::boolean, false),
           (s ->> 'cod_allowed')::boolean, coalesce(s ->> 'notes', ''), (select auth.uid())
      from unnest(v_ids) x
    on conflict (profile_id) do update
       set allowed_method_ids = excluded.allowed_method_ids,
           default_method_id  = excluded.default_method_id,
           fee_override_cents = excluded.fee_override_cents,
           free_shipping      = excluded.free_shipping,
           cod_allowed        = excluded.cod_allowed,
           notes              = excluded.notes,
           updated_by         = excluded.updated_by;
    get diagnostics v_count = row_count;
  end if;

  if cardinality(v_ids) > 1 or t ? 'tag' or t ? 'group_id' then
    perform private.write_audit('customer.bulk_delivery', 'account_delivery_settings', null, null,
      jsonb_build_object('target', t, 'settings', s, 'count', v_count));
  end if;
  return jsonb_build_object('count', v_count);
end;
$$;

-- -----------------------------------------------------------------------------
-- Inventory
-- -----------------------------------------------------------------------------
-- Filters: q (SKU prefix or product title fragment), location_id,
-- stock ('low' | 'out'), product_id. Cursor: {sku}.
create or replace function public.admin_inventory_list(
  p_filters jsonb default '{}'::jsonb,
  p_cursor jsonb default null,
  p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  f       jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_where text[] := array['true'];
  v_q     text := nullif(trim(f ->> 'q'), '');
  v_like  text;
  v_sku   text;
  v_th    integer := coalesce((select s.low_stock_threshold from public.store_settings s limit 1), 5);
  v_loc   uuid := case when coalesce(f ->> 'location_id', '') ~ '^[0-9a-fA-F-]{36}$' then (f ->> 'location_id')::uuid end;
  v_rows  jsonb;
begin
  perform private.require_permission('inventory.read');

  if coalesce(f ->> 'product_id', '') ~ '^[0-9a-fA-F-]{36}$' then
    v_where := v_where || text 'v.product_id = ($1 ->> ''product_id'')::uuid';
  end if;
  if v_q is not null then
    v_sku := upper(replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_')) || '%';
    v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    v_where := v_where || text '(v.sku like $2 or p.title ilike $3)';
  end if;
  if f ->> 'stock' = 'low' then
    v_where := v_where || text 'lv.available > 0 and lv.available <= $4';
  elsif f ->> 'stock' = 'out' then
    v_where := v_where || text 'lv.available <= 0';
  end if;
  if p_cursor is not null and p_cursor ? 'sku' then
    v_where := v_where || text 'v.sku > ($6 ->> ''sku'')';
  end if;

  execute format($q$
    select coalesce(jsonb_agg(to_jsonb(r) order by r.sku), '[]'::jsonb)
      from (
        select v.id as variant_id, v.sku, v.title as variant_title, v.is_active, p.id as product_id,
               p.title as product_title, p.status as product_status,
               lv.on_hand, lv.reserved, lv.available, lv.levels
          from public.product_variants v
          join public.products p on p.id = v.product_id
          cross join lateral (
            select coalesce(sum(il.on_hand), 0)::integer as on_hand,
                   coalesce(sum(il.reserved), 0)::integer as reserved,
                   coalesce(sum(il.on_hand - il.reserved), 0)::integer as available,
                   coalesce(jsonb_agg(jsonb_build_object('location_id', il.location_id, 'on_hand', il.on_hand,
                                                         'reserved', il.reserved) order by il.location_id), '[]'::jsonb) as levels
              from public.inventory_levels il
             where il.variant_id = v.id and ($5::uuid is null or il.location_id = $5)) lv
         where %s
         order by v.sku
         limit %s) r
    $q$, array_to_string(v_where, ' and '), v_limit + 1)
  into v_rows
  using f, v_sku, v_like, v_th, v_loc, p_cursor;

  if jsonb_array_length(v_rows) > v_limit then
    v_rows := v_rows - v_limit;
    return jsonb_build_object('rows', v_rows, 'has_more', true, 'low_stock_threshold', v_th,
      'next_cursor', jsonb_build_object('sku', v_rows -> (v_limit - 1) -> 'sku'));
  end if;
  return jsonb_build_object('rows', v_rows, 'has_more', false, 'next_cursor', null, 'low_stock_threshold', v_th);
end;
$$;

-- Stock adjustment with a reason: atomic, audit-logged, and never below what
-- is reserved for orders. p_mode 'delta' adds p_qty (may be negative);
-- 'set' sets on hand to p_qty (a stock count).
create or replace function public.admin_adjust_stock(
  p_variant_id uuid, p_location_id uuid, p_mode text, p_qty integer, p_reason_code text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  lv       public.inventory_levels;
  v_delta  integer;
  v_reason text := left(nullif(trim(coalesce(p_reason, '')), ''), 500);
begin
  perform private.require_permission('inventory.adjust');
  if p_mode not in ('delta', 'set') or p_qty is null or (p_mode = 'set' and p_qty < 0) or abs(p_qty) > 1000000 then
    perform private.checkout_error('invalid_request', '{"field":"qty"}');
  end if;
  if p_reason_code is null or p_reason_code not in ('received', 'correction', 'damaged', 'lost', 'returned', 'transfer', 'import') then
    perform private.checkout_error('invalid_request', '{"field":"reason_code"}');
  end if;
  if v_reason is null then
    perform private.checkout_error('reason_required');
  end if;
  if not exists (select 1 from public.product_variants where id = p_variant_id)
     or not exists (select 1 from public.inventory_locations where id = p_location_id) then
    perform private.checkout_error('not_found');
  end if;

  select * into lv from public.inventory_levels where variant_id = p_variant_id and location_id = p_location_id for update;
  if not found then
    lv.on_hand := 0;
    lv.reserved := 0;
  end if;
  v_delta := case p_mode when 'delta' then p_qty else p_qty - lv.on_hand end;
  if v_delta = 0 then
    return jsonb_build_object('on_hand', lv.on_hand, 'reserved', lv.reserved, 'delta', 0);
  end if;
  if lv.on_hand + v_delta < 0 then
    perform private.checkout_error('negative_stock', jsonb_build_object('on_hand', lv.on_hand));
  end if;
  if lv.on_hand + v_delta < lv.reserved then
    perform private.checkout_error('below_reserved', jsonb_build_object('reserved', lv.reserved, 'on_hand', lv.on_hand));
  end if;

  insert into public.inventory_levels (variant_id, location_id, on_hand, reserved)
  values (p_variant_id, p_location_id, lv.on_hand + v_delta, 0)
  on conflict (variant_id, location_id) do update set on_hand = public.inventory_levels.on_hand + v_delta;
  insert into public.inventory_adjustments (variant_id, location_id, delta, reason, reason_code, actor_id)
  values (p_variant_id, p_location_id, v_delta, v_reason, p_reason_code, (select auth.uid()));
  perform private.write_audit('inventory.adjust', 'inventory_level', p_variant_id::text || ':' || p_location_id::text,
    jsonb_build_object('on_hand', lv.on_hand),
    jsonb_build_object('on_hand', lv.on_hand + v_delta, 'delta', v_delta, 'reason_code', p_reason_code, 'reason', v_reason));
  return jsonb_build_object('on_hand', lv.on_hand + v_delta, 'reserved', lv.reserved, 'delta', v_delta);
end;
$$;

-- One variant: stock per location, history, and who is holding stock.
create or replace function public.admin_variant_stock(p_variant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.product_variants;
begin
  perform private.require_permission('inventory.read');
  select * into v from public.product_variants where id = p_variant_id;
  if not found then
    perform private.checkout_error('not_found');
  end if;
  return jsonb_build_object(
    'variant', jsonb_build_object('id', v.id, 'sku', v.sku, 'title', v.title, 'product_id', v.product_id,
                                  'product_title', (select p.title from public.products p where p.id = v.product_id)),
    'levels', coalesce((
      select jsonb_agg(jsonb_build_object('location_id', l.id, 'location', l.name, 'code', l.code, 'is_active', l.is_active,
                                          'on_hand', coalesce(il.on_hand, 0), 'reserved', coalesce(il.reserved, 0),
                                          'available', coalesce(il.on_hand - il.reserved, 0)) order by l.code)
        from public.inventory_locations l
        left join public.inventory_levels il on il.location_id = l.id and il.variant_id = v.id), '[]'::jsonb),
    'adjustments', coalesce((
      select jsonb_agg(x order by x.created_at desc) from (
        select a.id, a.delta, a.reason, a.reason_code, a.created_at, l.name as location, u.email as actor_email
          from public.inventory_adjustments a
          join public.inventory_locations l on l.id = a.location_id
          left join auth.users u on u.id = a.actor_id
         where a.variant_id = v.id
         order by a.created_at desc limit 100) x), '[]'::jsonb),
    'reservations', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'qty', r.qty, 'location', l.name, 'expires_at', r.expires_at,
                                          'order_id', r.order_id, 'cart_id', r.cart_id,
                                          'order_number', case when o.id is not null then private.order_prefix() || o.order_number end)
                       order by r.created_at)
        from public.inventory_reservations r
        join public.inventory_locations l on l.id = r.location_id
        left join public.orders o on o.id = r.order_id
       where r.variant_id = v.id), '[]'::jsonb));
end;
$$;

-- -----------------------------------------------------------------------------
-- Catalog list (product editing itself goes straight to the tables under RLS)
-- -----------------------------------------------------------------------------
create or replace function public.admin_products_list(
  p_filters jsonb default '{}'::jsonb,
  p_cursor jsonb default null,
  p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  f       jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_where text[] := array['true'];
  v_q     text := nullif(trim(f ->> 'q'), '');
  v_like  text;
  v_rows  jsonb;
  v_last  jsonb;
begin
  perform private.require_permission('catalog.read');
  if nullif(f ->> 'status', '') is not null then
    v_where := v_where || text 'p.status = ($1 ->> ''status'')::public.product_status';
  end if;
  if coalesce(f ->> 'category_id', '') ~ '^[0-9a-fA-F-]{36}$' then
    v_where := v_where || text 'exists (select 1 from public.product_categories pc where pc.product_id = p.id and pc.category_id = ($1 ->> ''category_id'')::uuid)';
  end if;
  if v_q is not null then
    v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    v_where := v_where || text '(p.title ilike $2 or exists (select 1 from public.product_variants v where v.product_id = p.id and v.sku = upper($3)))';
  end if;
  if p_cursor is not null and p_cursor ? 'created_at' and p_cursor ? 'id' then
    v_where := v_where || text '(p.created_at, p.id) < (($4 ->> ''created_at'')::timestamptz, ($4 ->> ''id'')::uuid)';
  end if;

  execute format($q$
    select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc, r.id desc), '[]'::jsonb)
      from (
        select p.id, p.title, p.slug, p.brand, p.status, p.publish_at, p.price_min_cents, p.price_max_cents,
               p.created_at, p.updated_at,
               (select count(*) from public.product_variants v where v.product_id = p.id)::integer as variants,
               (select coalesce(sum(il.on_hand - il.reserved), 0) from public.product_variants v
                  join public.inventory_levels il on il.variant_id = v.id where v.product_id = p.id)::integer as available,
               (select i.storage_path from public.product_images i where i.product_id = p.id order by i.sort_order limit 1) as image
          from public.products p
         where %s
         order by p.created_at desc, p.id desc
         limit %s) r
    $q$, array_to_string(v_where, ' and '), v_limit + 1)
  into v_rows
  using f, v_like, v_q, p_cursor;

  if jsonb_array_length(v_rows) > v_limit then
    v_rows := v_rows - v_limit;
    v_last := v_rows -> (v_limit - 1);
    return jsonb_build_object('rows', v_rows, 'has_more', true,
      'next_cursor', jsonb_build_object('created_at', v_last -> 'created_at', 'id', v_last -> 'id'));
  end if;
  return jsonb_build_object('rows', v_rows, 'has_more', false, 'next_cursor', null);
end;
$$;

-- -----------------------------------------------------------------------------
-- Audit log viewer
-- -----------------------------------------------------------------------------
-- Filters: actor_id, entity_type, entity_id, action, from / to (dates, store
-- timezone). Cursor: {created_at, id}.
create or replace function public.admin_audit_list(
  p_filters jsonb default '{}'::jsonb,
  p_cursor jsonb default null,
  p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  f       jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_tz    text := private.store_tz();
  v_where text[] := array['true'];
  v_from  timestamptz;
  v_to    timestamptz;
  v_rows  jsonb;
  v_last  jsonb;
begin
  perform private.require_permission('audit.read');
  if coalesce(f ->> 'actor_id', '') ~ '^[0-9a-fA-F-]{36}$' then
    v_where := v_where || text 'a.actor_id = ($1 ->> ''actor_id'')::uuid';
  end if;
  if nullif(f ->> 'entity_type', '') is not null then
    v_where := v_where || text 'a.entity_type = ($1 ->> ''entity_type'')';
  end if;
  if nullif(f ->> 'entity_id', '') is not null then
    v_where := v_where || text 'a.entity_id = ($1 ->> ''entity_id'')';
  end if;
  if nullif(f ->> 'action', '') is not null then
    v_where := v_where || text 'a.action = ($1 ->> ''action'')';
  end if;
  if nullif(f ->> 'from', '') is not null then
    v_from := ((f ->> 'from')::date)::timestamp at time zone v_tz;
    v_where := v_where || text 'a.created_at >= $2';
  end if;
  if nullif(f ->> 'to', '') is not null then
    v_to := ((f ->> 'to')::date + 1)::timestamp at time zone v_tz;
    v_where := v_where || text 'a.created_at < $3';
  end if;
  if p_cursor is not null and p_cursor ? 'created_at' and p_cursor ? 'id' then
    v_where := v_where || text '(a.created_at, a.id) < (($4 ->> ''created_at'')::timestamptz, ($4 ->> ''id'')::uuid)';
  end if;

  execute format($q$
    select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc, r.id desc), '[]'::jsonb)
      from (
        select a.id, a.created_at, a.actor_id, u.email as actor_email, a.actor_role, a.action,
               a.entity_type, a.entity_id, a.before, a.after, host(a.ip) as ip, a.user_agent, a.request_id
          from public.audit_log a
          left join auth.users u on u.id = a.actor_id
         where %s
         order by a.created_at desc, a.id desc
         limit %s) r
    $q$, array_to_string(v_where, ' and '), v_limit + 1)
  into v_rows
  using f, v_from, v_to, p_cursor;

  if jsonb_array_length(v_rows) > v_limit then
    v_rows := v_rows - v_limit;
    v_last := v_rows -> (v_limit - 1);
    return jsonb_build_object('rows', v_rows, 'has_more', true,
      'next_cursor', jsonb_build_object('created_at', v_last -> 'created_at', 'id', v_last -> 'id'));
  end if;
  return jsonb_build_object('rows', v_rows, 'has_more', false, 'next_cursor', null);
end;
$$;

-- Staff picker for filters (audit actor, order timeline).
create or replace function public.admin_staff_options()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (private.has_permission('audit.read') or private.has_permission('staff.read')) then
    perform private.require_permission('audit.read');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', sm.user_id, 'email', u.email, 'role', r.name, 'is_active', sm.is_active) order by u.email)
      from public.staff_members sm
      join auth.users u on u.id = sm.user_id
      join public.staff_roles r on r.id = sm.role_id), '[]'::jsonb);
end;
$$;

-- -----------------------------------------------------------------------------
-- Product image management: staff with catalog.read can list/inspect objects in
-- the bucket (the admin confirms an upload landed before recording it, and the
-- Storage API reads the row back on delete). Public delivery is unaffected.
-- -----------------------------------------------------------------------------
create policy "catalog.read lists product images" on storage.objects
  for select to authenticated
  using (bucket_id = 'product-images' and (select private.has_permission('catalog.read')));

-- -----------------------------------------------------------------------------
-- Realtime: the admin live order feed subscribes to inserts on orders. RLS
-- applies to Realtime too: staff with orders.read see every order, customers
-- only their own (the storefront doesn't subscribe).
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'orders') then
    alter publication supabase_realtime add table public.orders;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Grants: admin_* functions are for signed-in staff only (each checks its own
-- permission); never anon. Supabase's default privileges grant EXECUTE on new
-- public functions to anon, so revoke explicitly.
-- -----------------------------------------------------------------------------
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname like 'admin\_%'
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end;
$$;
