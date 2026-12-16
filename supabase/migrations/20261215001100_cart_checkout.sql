-- =============================================================================
-- Phase 4: carts, delivery resolution, checkout quote, discounts, place_order,
-- payments (Stripe webhooks via queue, Cash on Delivery), reservation expiry.
--
-- Everything a shopper does goes through security definer RPCs in this file.
-- The tables keep their deny-by-default RLS. One quote function
-- (private.compute_quote) prices a cart: the checkout page shows its result and
-- place_order() recomputes it inside the order transaction, so the client is
-- never trusted with prices, fees, discounts or availability.
--
-- Error contract: RPCs raise SQLSTATE P0001 with a machine-readable code as the
-- message (cart_empty, out_of_stock, slot_full, ...) and JSON in DETAIL.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Settings and columns
-- -----------------------------------------------------------------------------
create or replace function private.is_valid_timezone(p_tz text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  perform timestamptz '2000-01-01 00:00:00+00' at time zone p_tz;
  return true;
exception when others then
  return false;
end;
$$;
revoke all on function private.is_valid_timezone(text) from public;
-- Used by a CHECK constraint, so whoever edits store settings must be able to run it.
grant execute on function private.is_valid_timezone(text) to authenticated, service_role;

alter table public.store_settings
  -- Same-day cut-offs and slot dates are evaluated in the store's local time.
  add column timezone       text    not null default 'UTC' check (private.is_valid_timezone(timezone)),
  add column stripe_enabled boolean not null default true,
  add column cod_enabled    boolean not null default true;

alter table public.orders
  -- Capability for guests: the confirmation/tracking link carries it.
  add column access_token   uuid not null default gen_random_uuid(),
  -- Guest cart token at checkout: an idempotent retry must come from the same cart.
  add column checkout_token uuid;

-- Who redeemed a code: the profile id, or email:/phone: for guests (per-customer limits).
alter table public.discount_redemptions add column customer_key text;
create index discount_redemptions_customer_idx on public.discount_redemptions (discount_id, customer_key);

-- Expiry job: unpaid card orders by reservation deadline.
create index inventory_reservations_order_expires_idx on public.inventory_reservations (expires_at, order_id)
  where order_id is not null;

-- Redemptions bump discounts.usage_count on every order: audit real edits only.
drop trigger audit_row_change on public.discounts;
create trigger audit_row_change after insert or delete on public.discounts
  for each row execute function private.audit_row_change('id');
create trigger audit_row_change_update after update on public.discounts
  for each row
  when ((to_jsonb(old) - 'usage_count' - 'updated_at') is distinct from (to_jsonb(new) - 'usage_count' - 'updated_at'))
  execute function private.audit_row_change('id');

-- Postal patterns are regexes evaluated at checkout: reject invalid ones on write
-- instead of breaking every checkout for that country.
create or replace function private.validate_delivery_zone()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_pat text;
begin
  foreach v_pat in array new.postal_patterns loop
    begin
      perform '' ~ v_pat;
    exception when others then
      raise exception 'invalid postal pattern: %', v_pat using errcode = '22023';
    end;
  end loop;
  new.countries := array(select upper(trim(c)) from unnest(new.countries) c);
  new.regions := array(select upper(trim(r)) from unnest(new.regions) r);
  return new;
end;
$$;
revoke all on function private.validate_delivery_zone() from public;
create trigger validate_delivery_zone before insert or update on public.delivery_zones
  for each row execute function private.validate_delivery_zone();
update public.delivery_zones set regions = regions; -- normalise existing rows

-- -----------------------------------------------------------------------------
-- Small helpers (mirrored in packages/core/money.ts)
-- -----------------------------------------------------------------------------
create or replace function private.apply_bps(p_amount integer, p_bps integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select ((p_amount::bigint * p_bps + 5000) / 10000)::integer;
$$;

-- Largest-remainder split of p_total across weights; ties go to the earliest
-- index. Same algorithm as allocate() in packages/core/money.ts.
create or replace function private.allocate(p_total integer, p_weights integer[])
returns integer[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_n     integer := coalesce(cardinality(p_weights), 0);
  v_sum   bigint := 0;
  v_parts integer[] := '{}'::integer[];
  v_rem   integer;
  r       record;
begin
  if v_n = 0 then return '{}'::integer[]; end if;
  select coalesce(sum(w), 0) into v_sum from unnest(p_weights) w;
  if v_sum <= 0 then
    v_parts := array_fill(0, array[v_n]);
    v_parts[1] := p_total;
    return v_parts;
  end if;
  for i in 1..v_n loop
    v_parts := v_parts || ((p_total::bigint * p_weights[i]) / v_sum)::integer;
  end loop;
  v_rem := p_total - (select sum(x) from unnest(v_parts) x);
  for r in
    select i, ((p_total::bigint * p_weights[i]) % v_sum) as frac
      from generate_series(1, v_n) i
     order by 2 desc, 1
  loop
    exit when v_rem <= 0;
    v_parts[r.i] := v_parts[r.i] + 1;
    v_rem := v_rem - 1;
  end loop;
  return v_parts;
end;
$$;
revoke all on function private.apply_bps(integer, integer) from public;
revoke all on function private.allocate(integer, integer[]) from public;

create or replace function private.checkout_error(p_code text, p_detail jsonb default '{}'::jsonb)
returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = p_code, detail = p_detail::text;
end;
$$;
revoke all on function private.checkout_error(text, jsonb) from public;

-- Store-local "now" for slot dates and same-day cut-offs.
create or replace function private.store_local_now()
returns timestamp
language sql
stable
set search_path = ''
as $$
  select now() at time zone coalesce((select s.timezone from public.store_settings s limit 1), 'UTC');
$$;
revoke all on function private.store_local_now() from public;

-- -----------------------------------------------------------------------------
-- Carts
-- -----------------------------------------------------------------------------
-- Resolves the caller's cart. Signed in: the account cart; a guest cart passed
-- by token is merged into it (quantities added, capped at 999) and deleted.
-- Guest: the cart with that token, which must not belong to an account.
create or replace function private.resolve_cart(
  p_token uuid, p_create boolean,
  out cart_id uuid, out token uuid, out merged boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_guest uuid;
begin
  merged := false;
  if v_uid is not null then
    select c.id into cart_id from public.carts c where c.profile_id = v_uid;
    if p_token is not null then
      select c.id into v_guest from public.carts c where c.anonymous_token = p_token and c.profile_id is null for update;
    end if;
    if cart_id is null and (p_create or v_guest is not null) then
      insert into public.carts (profile_id, currency)
      values (v_uid, (select s.currency from public.store_settings s limit 1))
      on conflict (profile_id) where profile_id is not null do update set updated_at = now()
      returning id into cart_id;
    end if;
    if v_guest is not null then
      insert into public.cart_items (cart_id, variant_id, qty)
      select resolve_cart.cart_id, gi.variant_id, gi.qty from public.cart_items gi where gi.cart_id = v_guest
      on conflict on constraint cart_items_pkey
      do update set qty = least(999, public.cart_items.qty + excluded.qty), updated_at = now();
      delete from public.carts where id = v_guest;
      merged := true;
    end if;
    token := null;
  else
    if p_token is not null then
      select c.id, c.anonymous_token into cart_id, token
        from public.carts c where c.anonymous_token = p_token and c.profile_id is null;
    end if;
    if cart_id is null and p_create then
      insert into public.carts (anonymous_token, currency)
      values (gen_random_uuid(), (select s.currency from public.store_settings s limit 1))
      returning id, anonymous_token into cart_id, token;
    end if;
  end if;
end;
$$;
revoke all on function private.resolve_cart(uuid, boolean) from public;

-- Customer group price (default_discount_percent) as basis points.
create or replace function private.group_discount_bps(p_profile_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select round(g.default_discount_percent * 100)::integer
      from public.profiles p join public.customer_groups g on g.id = p.customer_group_id
     where p.id = p_profile_id), 0);
$$;
revoke all on function private.group_discount_bps(uuid) from public;

-- Cart lines with live prices, availability and a thumbnail. Ordered by
-- variant_id: the canonical order for discount allocation (same in core).
create or replace function private.cart_lines(p_cart_id uuid, p_group_bps integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'variant_id', v.id,
           'product_id', p.id,
           'sku', v.sku,
           'slug', p.slug,
           'title', p.title,
           'variant_title', v.title,
           'options', v.options,
           'list_price_cents', v.price_cents,
           'unit_price_cents', v.price_cents - private.apply_bps(v.price_cents, p_group_bps),
           'compare_at_cents', v.compare_at_cents,
           'qty', ci.qty,
           'weight_g', v.weight_g,
           'purchasable', v.is_active and p.status = 'active',
           'available', coalesce(st.available, 0),
           'image', img.image
         ) order by v.id), '[]'::jsonb)
    from public.cart_items ci
    join public.product_variants v on v.id = ci.variant_id
    join public.products p on p.id = v.product_id
    left join lateral (
      select sum(greatest(il.on_hand - il.reserved, 0))::integer as available
        from public.inventory_levels il where il.variant_id = v.id
    ) st on true
    left join lateral (
      select jsonb_build_object('path', pi.storage_path, 'alt', pi.alt, 'width', pi.width, 'height', pi.height) as image
        from public.product_images pi where pi.product_id = p.id
       order by pi.sort_order, pi.id limit 1
    ) img on true
   where ci.cart_id = p_cart_id;
$$;
revoke all on function private.cart_lines(uuid, integer) from public;

create or replace function private.cart_summary(p_cart_id uuid, p_token uuid, p_merged boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_lines jsonb := '[]'::jsonb;
begin
  if p_cart_id is not null then
    v_lines := private.cart_lines(p_cart_id, private.group_discount_bps(auth.uid()));
  end if;
  return jsonb_build_object(
    'token', p_token,
    'merged', p_merged,
    'currency', (select s.currency from public.store_settings s limit 1),
    'items', v_lines,
    'item_count', coalesce((select sum((l ->> 'qty')::integer) from jsonb_array_elements(v_lines) l), 0),
    'subtotal_cents', coalesce((
      select sum((l ->> 'unit_price_cents')::integer * (l ->> 'qty')::integer)
        from jsonb_array_elements(v_lines) l where (l ->> 'purchasable')::boolean), 0));
end;
$$;
revoke all on function private.cart_summary(uuid, uuid, boolean) from public;

-- The caller's cart (guest by token, or the account cart). Volatile: a guest
-- cart passed by a signed-in shopper is merged here.
create or replace function public.cart_view(p_cart_token uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  select * into r from private.resolve_cart(p_cart_token, false);
  return private.cart_summary(r.cart_id, r.token, r.merged);
end;
$$;

-- Adds to (p_mode 'add') or sets (p_mode 'set', 0 removes) a line. Creates the
-- cart on first add; the returned `token` is the guest cart cookie.
create or replace function public.cart_update(
  p_variant_id uuid, p_qty integer, p_mode text default 'add', p_cart_token uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r      record;
  v_lines integer;
begin
  if p_mode not in ('add', 'set') then
    perform private.checkout_error('invalid_request', jsonb_build_object('field', 'mode'));
  end if;
  if p_qty is null or p_qty < 0 or p_qty > 999 or (p_mode = 'add' and p_qty = 0) then
    perform private.checkout_error('invalid_quantity');
  end if;
  if p_qty > 0 and not exists (
    select 1 from public.product_variants v join public.products p on p.id = v.product_id
     where v.id = p_variant_id and v.is_active and p.status = 'active') then
    perform private.checkout_error('item_unavailable', jsonb_build_object('variant_id', p_variant_id));
  end if;

  select * into r from private.resolve_cart(p_cart_token, p_qty > 0);
  if r.cart_id is null then
    return private.cart_summary(null, null, false);
  end if;

  if p_mode = 'set' and p_qty = 0 then
    delete from public.cart_items where cart_id = r.cart_id and variant_id = p_variant_id;
  else
    select count(*) into v_lines from public.cart_items where cart_id = r.cart_id and variant_id <> p_variant_id;
    if v_lines >= 100 then
      perform private.checkout_error('cart_full', jsonb_build_object('max_lines', 100));
    end if;
    insert into public.cart_items (cart_id, variant_id, qty) values (r.cart_id, p_variant_id, p_qty)
    on conflict on constraint cart_items_pkey do update
      set qty = case when p_mode = 'add' then least(999, public.cart_items.qty + excluded.qty) else excluded.qty end,
          updated_at = now();
  end if;
  update public.carts set updated_at = now() where id = r.cart_id;
  return private.cart_summary(r.cart_id, r.token, r.merged);
end;
$$;

-- -----------------------------------------------------------------------------
-- Delivery resolution (spec §6). Mirrored by resolveDeliveryMethods() in
-- packages/core/delivery.ts; the pgTAP and unit tests use the same scenarios.
--
--   available = active methods
--             ∩ methods serving the address's zone (the most specific matching
--               zone decides: postal pattern > region > country)
--             ∩ (account.allowed ?? group.allowed ?? all)
--             − slot methods (scheduled, same_day) with no bookable slot
--             − methods failing cart rules (config.max_weight_g, config.excluded_product_ids)
--             − pickup methods without an active pickup location
--   fee       = account override ?? group override ?? zone override ?? base fee
--               → 0 if account/group free_shipping, or subtotal ≥ free_over_cents
--
-- p_subtotal_cents is the merchandise subtotal after discounts.
-- -----------------------------------------------------------------------------
create or replace function private.delivery_options(
  p_profile_id uuid, p_address jsonb, p_weight_g integer, p_product_ids uuid[], p_subtotal_cents integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_acct     public.account_delivery_settings;
  v_grp      public.group_delivery_settings;
  v_allowed  uuid[];
  v_now      timestamp := private.store_local_now();
  v_today    date := v_now::date;
  v_time     time := v_now::time;
  v_country  text := upper(trim(coalesce(p_address ->> 'country', '')));
  v_region   text := upper(trim(coalesce(p_address ->> 'region', '')));
  v_postal   text := upper(regexp_replace(coalesce(p_address ->> 'postal_code', ''), '\s', '', 'g'));
  v_result   jsonb;
begin
  if v_country = '' then
    return '[]'::jsonb;
  end if;
  if p_profile_id is not null then
    select * into v_acct from public.account_delivery_settings where profile_id = p_profile_id;
    select gds.* into v_grp
      from public.profiles p join public.group_delivery_settings gds on gds.customer_group_id = p.customer_group_id
     where p.id = p_profile_id;
  end if;
  v_allowed := coalesce(v_acct.allowed_method_ids, v_grp.allowed_method_ids);

  with zones as (
    select z.id,
           case when cardinality(z.postal_patterns) > 0 then 3
                when cardinality(z.regions) > 0 then 2 else 1 end as specificity
      from public.delivery_zones z
     where z.is_active
       and v_country = any (z.countries)
       and (cardinality(z.regions) = 0 or v_region = any (z.regions))
       and (cardinality(z.postal_patterns) = 0 or exists (select 1 from unnest(z.postal_patterns) pat where v_postal ~ pat))
  ),
  method_zone as (
    select distinct on (mz.method_id) mz.method_id, mz.is_available, mz.fee_override_cents
      from public.delivery_method_zones mz join zones z on z.id = mz.zone_id
     order by mz.method_id, z.specificity desc, mz.is_available desc, mz.fee_override_cents asc nulls last, z.id
  ),
  methods as (
    select m.*, mz.fee_override_cents as zone_fee_cents,
           m.type in ('scheduled', 'same_day') as requires_slot
      from public.delivery_methods m
      join method_zone mz on mz.method_id = m.id and mz.is_available
     where m.is_active
       and (v_allowed is null or m.id = any (v_allowed))
       and (m.config ->> 'max_weight_g' is null or p_weight_g <= (m.config ->> 'max_weight_g')::integer)
       and not coalesce(jsonb_typeof(m.config -> 'excluded_product_ids') = 'array'
                        and (m.config -> 'excluded_product_ids') ?| p_product_ids::text[], false)
  ),
  slots as (
    select s.method_id,
           jsonb_agg(jsonb_build_object(
             'id', s.id, 'date', s.date,
             'start_time', to_char(s.start_time, 'HH24:MI'), 'end_time', to_char(s.end_time, 'HH24:MI'),
             'remaining', s.capacity - s.booked) order by s.date, s.start_time) as slots
      from public.delivery_slots s join methods m on m.id = s.method_id
     where m.requires_slot
       and s.booked < s.capacity
       and ((m.type = 'same_day' and s.date = v_today and s.start_time > v_time
             and (m.config ->> 'cutoff_time' is null or v_time < (m.config ->> 'cutoff_time')::time))
         or (m.type = 'scheduled' and s.date >= v_today + greatest(m.eta_min_days, 1) and s.date <= v_today + 30))
     group by s.method_id
  ),
  pickups as (
    select pl.method_id,
           jsonb_agg(jsonb_build_object('id', pl.id, 'name', pl.name, 'address', pl.address, 'hours', pl.hours)
                     order by pl.name, pl.id) as locations
      from public.pickup_locations pl join methods m on m.id = pl.method_id
     where pl.is_active and m.type = 'pickup'
     group by pl.method_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id, 'code', m.code, 'name', m.name, 'description', m.description, 'type', m.type,
           'eta_min_days', m.eta_min_days, 'eta_max_days', m.eta_max_days,
           'base_fee_cents', m.base_fee_cents,
           'fee_cents', case
               when coalesce(v_acct.free_shipping, false) or coalesce(v_grp.free_shipping, false) then 0
               when m.free_over_cents is not null and p_subtotal_cents >= m.free_over_cents then 0
               else coalesce(v_acct.fee_override_cents, v_grp.fee_override_cents, m.zone_fee_cents, m.base_fee_cents)
             end,
           'requires_slot', m.requires_slot,
           'slots', coalesce(s.slots, '[]'::jsonb),
           'pickup_locations', coalesce(pk.locations, '[]'::jsonb)
         ) order by m.sort_order, m.name), '[]'::jsonb)
    into v_result
    from methods m
    left join slots s on s.method_id = m.id
    left join pickups pk on pk.method_id = m.id
   where (not m.requires_slot or s.slots is not null)
     and (m.type <> 'pickup' or pk.locations is not null);

  return v_result;
end;
$$;
revoke all on function private.delivery_options(uuid, jsonb, integer, uuid[], integer) from public;

-- Default method for a shopper: their own preference, then the account default,
-- then the group default, when it is among the available methods.
create or replace function private.default_delivery_method(p_profile_id uuid, p_methods jsonb)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.id
    from (
      select p.preferred_delivery_method_id as id, 1 as rank from public.profiles p where p.id = p_profile_id
      union all
      select a.default_method_id, 2 from public.account_delivery_settings a where a.profile_id = p_profile_id
      union all
      select g.default_method_id, 3
        from public.profiles p join public.group_delivery_settings g on g.customer_group_id = p.customer_group_id
       where p.id = p_profile_id
    ) c
   where c.id is not null
     and exists (select 1 from jsonb_array_elements(p_methods) m where (m ->> 'id')::uuid = c.id)
   order by c.rank
   limit 1;
$$;
revoke all on function private.default_delivery_method(uuid, jsonb) from public;

-- -----------------------------------------------------------------------------
-- Discounts. Mirrored by evaluateDiscounts() in packages/core/pricing.ts.
--
-- Candidates: every active automatic discount plus the entered code. A
-- candidate applies when it is inside its date window, the customer's group is
-- eligible, the cart subtotal reaches min_subtotal_cents, usage limits allow
-- it and at least one line is eligible (products / categories incl. children).
-- Stacking: all stackable item discounts apply; of the non-stackable ones only
-- the largest (ties: the entered code, then oldest). Free-shipping discounts
-- always combine. Discounts are applied in that order to what is left of each
-- line, so the total can never exceed the subtotal.
-- -----------------------------------------------------------------------------

-- Per-line amounts of one discount against base line amounts (cents).
create or replace function private.discount_line_amounts(
  p_type public.discount_type, p_value integer, p_config jsonb,
  p_eligible boolean[], p_unit integer[], p_qty integer[], p_base integer[])
returns integer[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_n       integer := cardinality(p_base);
  v_weights integer[] := '{}'::integer[];
  v_out     integer[];
  v_total   integer := 0;
  v_buy     integer;
  v_get     integer;
  v_bps     integer;
  v_units   integer;
  r         record;
begin
  if v_n is null or v_n = 0 then return '{}'::integer[]; end if;
  for i in 1..v_n loop
    v_weights := v_weights || case when p_eligible[i] then p_base[i] else 0 end;
  end loop;
  select coalesce(sum(w), 0) into v_total from unnest(v_weights) w;

  if p_type = 'percent' then
    return private.allocate(private.apply_bps(v_total, least(p_value, 10000)), v_weights);
  elsif p_type = 'fixed' then
    return private.allocate(least(p_value, v_total), v_weights);
  elsif p_type = 'bxgy' then
    v_buy := greatest(coalesce((p_config ->> 'buy_qty')::integer, 1), 1);
    v_get := greatest(coalesce((p_config ->> 'get_qty')::integer, 1), 1);
    v_bps := least(greatest(coalesce((p_config ->> 'get_percent_bps')::integer, 10000), 0), 10000);
    v_out := array_fill(0, array[v_n]);
    select coalesce(sum(p_qty[i]), 0) into v_units from generate_series(1, v_n) i where p_eligible[i];
    -- Units most expensive first; in every full group of buy+get units the last
    -- `get` (cheapest) units are discounted.
    for r in
      select u.line, u.price, (row_number() over (order by u.price desc, u.line) - 1) as pos
        from (select i as line, p_unit[i] as price from generate_series(1, v_n) i, generate_series(1, p_qty[i])
               where p_eligible[i]) u
    loop
      if r.pos % (v_buy + v_get) >= v_buy and r.pos < (v_units / (v_buy + v_get)) * (v_buy + v_get) then
        v_out[r.line] := v_out[r.line] + private.apply_bps(r.price, v_bps);
      end if;
    end loop;
    for i in 1..v_n loop
      v_out[i] := least(v_out[i], greatest(p_base[i], 0));
    end loop;
    return v_out;
  end if;
  return array_fill(0, array[v_n]); -- free_shipping: no line amounts
end;
$$;
revoke all on function private.discount_line_amounts(public.discount_type, integer, jsonb, boolean[], integer[], integer[], integer[]) from public;

create or replace function private.evaluate_discounts(
  p_lines jsonb, p_subtotal_cents integer, p_group_id uuid, p_code text, p_customer_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_code        text := nullif(upper(trim(coalesce(p_code, ''))), '');
  v_n           integer := jsonb_array_length(coalesce(p_lines, '[]'::jsonb));
  v_prod        uuid[];
  v_var         uuid[];
  v_unit        integer[];
  v_qty         integer[];
  v_full        integer[];
  v_remaining   integer[];
  v_line_disc   integer[];
  v_eligible    boolean[];
  v_amounts     integer[];
  v_cands       jsonb := '[]'::jsonb;
  v_code_status text;
  v_code_found  boolean := false;
  v_reason      text;
  v_winner      jsonb;
  v_applied     jsonb := '[]'::jsonb;
  v_free_ship   boolean := false;
  v_sum         integer;
  d             record;
  c             jsonb;
  v_cats        uuid[];
begin
  select coalesce(array_agg((l ->> 'product_id')::uuid order by o), '{}'),
         coalesce(array_agg((l ->> 'variant_id')::uuid order by o), '{}'),
         coalesce(array_agg((l ->> 'unit_price_cents')::integer order by o), '{}'),
         coalesce(array_agg((l ->> 'qty')::integer order by o), '{}')
    into v_prod, v_var, v_unit, v_qty
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality t(l, o);
  v_full := '{}'::integer[];
  for i in 1..v_n loop v_full := v_full || (v_unit[i] * v_qty[i]); end loop;
  v_remaining := v_full;
  v_line_disc := case when v_n > 0 then array_fill(0, array[v_n]) else '{}'::integer[] end;

  for d in
    select * from public.discounts
     where (code is null and is_active) or (v_code is not null and code = v_code)
     order by (code is null), created_at, id
  loop
    if d.code is not null then v_code_found := true; end if;
    v_reason := null;
    if not d.is_active or (d.starts_at is not null and d.starts_at > now()) then
      v_reason := 'invalid';
    elsif d.ends_at is not null and d.ends_at <= now() then
      v_reason := 'expired';
    elsif d.eligible_group_ids is not null and (p_group_id is null or not p_group_id = any (d.eligible_group_ids)) then
      v_reason := 'not_eligible';
    elsif p_subtotal_cents < d.min_subtotal_cents then
      v_reason := 'min_subtotal';
    elsif d.usage_limit is not null and d.usage_count >= d.usage_limit then
      v_reason := 'exhausted';
    elsif d.per_customer_limit is not null and p_customer_key is not null and (
      select count(*) from public.discount_redemptions dr
       where dr.discount_id = d.id and dr.customer_key = p_customer_key) >= d.per_customer_limit then
      v_reason := 'limit_reached';
    end if;

    if v_reason is null then
      if d.eligible_category_ids is not null then
        with recursive tree as (
          select c.id from public.categories c where c.id = any (d.eligible_category_ids)
          union
          select c.id from public.categories c join tree t on c.parent_id = t.id
        )
        select coalesce(array_agg(id), '{}') into v_cats from tree;
      end if;
      v_eligible := '{}'::boolean[];
      for i in 1..v_n loop
        v_eligible := v_eligible || (
          (d.eligible_product_ids is null and d.eligible_category_ids is null)
          or (d.eligible_product_ids is not null and v_prod[i] = any (d.eligible_product_ids))
          or (d.eligible_category_ids is not null and exists (
                select 1 from public.product_categories pc
                 where pc.product_id = v_prod[i] and pc.category_id = any (v_cats))));
      end loop;
      if not (true = any (v_eligible)) then
        v_reason := 'not_eligible';
      end if;
    end if;

    if d.code is not null then v_code_status := coalesce(v_reason, 'applied'); end if;
    if v_reason is null then
      v_amounts := private.discount_line_amounts(d.type, d.value, d.config, v_eligible, v_unit, v_qty, v_full);
      v_cands := v_cands || jsonb_build_object(
        'id', d.id, 'code', d.code, 'title', d.title, 'type', d.type, 'value', d.value, 'config', d.config,
        'stackable', d.stackable, 'eligible', to_jsonb(v_eligible),
        'amount', (select coalesce(sum(a), 0) from unnest(v_amounts) a),
        'usage_limited', d.usage_limit is not null, 'per_customer_limit', d.per_customer_limit);
    end if;
  end loop;

  if v_code is not null and not v_code_found then
    v_code_status := 'invalid';
  end if;

  -- Largest non-stackable item discount (candidates are already in tie-break order).
  select x into v_winner
    from jsonb_array_elements(v_cands) with ordinality t(x, o)
   where x ->> 'type' <> 'free_shipping' and not (x ->> 'stackable')::boolean and (x ->> 'amount')::integer > 0
   order by (x ->> 'amount')::integer desc, o
   limit 1;

  for c in
    select x from jsonb_array_elements(v_cands) with ordinality t(x, o)
     where (x ->> 'type' = 'free_shipping')
        or ((x ->> 'stackable')::boolean and (x ->> 'amount')::integer > 0)
        or (v_winner is not null and x ->> 'id' = v_winner ->> 'id')
     order by (v_winner is not null and x ->> 'id' = v_winner ->> 'id') desc, o
  loop
    if c ->> 'type' = 'free_shipping' then
      v_free_ship := true;
      v_applied := v_applied || jsonb_build_object(
        'id', c -> 'id', 'code', c -> 'code', 'title', c -> 'title', 'type', c -> 'type', 'amount_cents', 0,
        'usage_limited', c -> 'usage_limited', 'per_customer_limit', c -> 'per_customer_limit');
      continue;
    end if;
    select array_agg(e::boolean order by o) into v_eligible
      from jsonb_array_elements_text(c -> 'eligible') with ordinality t(e, o);
    v_amounts := private.discount_line_amounts(
      (c ->> 'type')::public.discount_type, (c ->> 'value')::integer, c -> 'config',
      v_eligible, v_unit, v_qty, v_remaining);
    v_sum := 0;
    for i in 1..v_n loop
      v_remaining[i] := v_remaining[i] - v_amounts[i];
      v_line_disc[i] := v_line_disc[i] + v_amounts[i];
      v_sum := v_sum + v_amounts[i];
    end loop;
    if v_sum > 0 then
      v_applied := v_applied || jsonb_build_object(
        'id', c -> 'id', 'code', c -> 'code', 'title', c -> 'title', 'type', c -> 'type', 'amount_cents', v_sum,
        'usage_limited', c -> 'usage_limited', 'per_customer_limit', c -> 'per_customer_limit');
    end if;
  end loop;

  if v_code_status = 'applied' and not exists (
    select 1 from jsonb_array_elements(v_applied) a where a ->> 'code' = v_code) then
    v_code_status := 'not_combinable';
  end if;

  return jsonb_build_object(
    'applied', v_applied,
    'free_shipping', v_free_ship,
    'discount_cents', (select coalesce(sum(x), 0) from unnest(v_line_disc) x),
    'line_discounts', coalesce((select jsonb_object_agg(v_var[i], v_line_disc[i]) from generate_series(1, v_n) i), '{}'::jsonb),
    'code', v_code,
    'code_status', v_code_status);
end;
$$;
revoke all on function private.evaluate_discounts(jsonb, integer, uuid, text, text) from public;

-- -----------------------------------------------------------------------------
-- Addresses and contact
-- -----------------------------------------------------------------------------
-- Whitelisted, trimmed address snapshot from a saved address (must belong to
-- p_profile_id) or from untrusted JSON. Null when neither is usable.
create or replace function private.address_snapshot(p_profile_id uuid, p_address_id uuid, p_address jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  a jsonb;
begin
  if p_address_id is not null then
    if p_profile_id is null then return null; end if;
    select jsonb_build_object('full_name', ad.full_name, 'phone', ad.phone, 'line1', ad.line1, 'line2', ad.line2,
                              'city', ad.city, 'region', ad.region, 'postal_code', ad.postal_code, 'country', ad.country)
      into a from public.addresses ad where ad.id = p_address_id and ad.profile_id = p_profile_id;
    return a;
  end if;
  if p_address is null or jsonb_typeof(p_address) <> 'object' then return null; end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'full_name',   left(nullif(trim(p_address ->> 'full_name'), ''), 200),
    'phone',       nullif(trim(p_address ->> 'phone'), ''),
    'line1',       left(nullif(trim(p_address ->> 'line1'), ''), 200),
    'line2',       left(nullif(trim(p_address ->> 'line2'), ''), 200),
    'city',        left(nullif(trim(p_address ->> 'city'), ''), 100),
    'region',      left(nullif(trim(p_address ->> 'region'), ''), 100),
    'postal_code', left(nullif(trim(p_address ->> 'postal_code'), ''), 20),
    'country',     upper(nullif(trim(p_address ->> 'country'), ''))));
end;
$$;
revoke all on function private.address_snapshot(uuid, uuid, jsonb) from public;

create or replace function private.address_is_complete(a jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select a is not null
     and coalesce(a ->> 'full_name', '') <> ''
     and coalesce(a ->> 'line1', '') <> ''
     and coalesce(a ->> 'city', '') <> ''
     and coalesce(a ->> 'country', '') ~ '^[A-Z]{2}$'
     and (a ->> 'phone' is null or a ->> 'phone' ~ '^\+[1-9][0-9]{6,14}$');
$$;
revoke all on function private.address_is_complete(jsonb) from public;

-- Identity for per-customer discount limits.
create or replace function private.customer_key(p_profile_id uuid, p_contact jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_profile_id is not null then p_profile_id::text
    when coalesce(p_contact ->> 'email', '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then 'email:' || lower(trim(p_contact ->> 'email'))
    when coalesce(p_contact ->> 'phone', '') ~ '^\+[1-9][0-9]{6,14}$' then 'phone:' || (p_contact ->> 'phone')
  end;
$$;
revoke all on function private.customer_key(uuid, jsonb) from public;

-- -----------------------------------------------------------------------------
-- Quote: the one place a cart is priced
-- -----------------------------------------------------------------------------
create or replace function private.compute_quote(
  p_cart_id uuid, p_profile_id uuid, p_address jsonb,
  p_method_id uuid, p_slot_id uuid, p_pickup_location_id uuid,
  p_discount_code text, p_customer_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s            public.store_settings;
  v_group      uuid;
  v_all        jsonb;
  v_lines      jsonb;
  v_problems   jsonb;
  v_subtotal   integer;
  v_weight     integer;
  v_products   uuid[];
  v_disc       jsonb;
  v_merch      integer;
  v_methods    jsonb := '[]'::jsonb;
  v_selected   jsonb;
  v_fee        integer := 0;
  v_ship_disc  integer := 0;
  v_shipping   integer := 0;
  v_taxable    integer;
  v_tax        integer;
  v_total      integer;
  v_providers  text[] := '{}'::text[];
  v_cod        boolean;
begin
  select * into s from public.store_settings limit 1;
  if p_profile_id is not null then
    select p.customer_group_id into v_group from public.profiles p where p.id = p_profile_id;
  end if;

  v_all := case when p_cart_id is null then '[]'::jsonb
                else private.cart_lines(p_cart_id, private.group_discount_bps(p_profile_id)) end;
  select coalesce(jsonb_agg(l order by o), '[]'::jsonb) into v_lines
    from jsonb_array_elements(v_all) with ordinality t(l, o) where (l ->> 'purchasable')::boolean;
  select coalesce(jsonb_agg(case
           when not (l ->> 'purchasable')::boolean
             then jsonb_build_object('code', 'item_unavailable', 'variant_id', l -> 'variant_id', 'title', l -> 'title')
           else jsonb_build_object('code', 'out_of_stock', 'variant_id', l -> 'variant_id', 'title', l -> 'title',
                                   'requested', l -> 'qty', 'available', l -> 'available') end), '[]'::jsonb)
    into v_problems
    from jsonb_array_elements(v_all) l
   where not (l ->> 'purchasable')::boolean or (l ->> 'qty')::integer > (l ->> 'available')::integer;

  select coalesce(sum((l ->> 'unit_price_cents')::integer * (l ->> 'qty')::integer), 0),
         coalesce(sum((l ->> 'weight_g')::integer * (l ->> 'qty')::integer), 0),
         coalesce(array_agg(distinct (l ->> 'product_id')::uuid), '{}')
    into v_subtotal, v_weight, v_products
    from jsonb_array_elements(v_lines) l;

  v_disc := private.evaluate_discounts(v_lines, v_subtotal, v_group, p_discount_code, p_customer_key);
  v_merch := v_subtotal - (v_disc ->> 'discount_cents')::integer;

  if p_address is not null then
    v_methods := private.delivery_options(p_profile_id, p_address, v_weight, v_products, v_merch);
  end if;
  select m into v_selected from jsonb_array_elements(v_methods) m where (m ->> 'id')::uuid = p_method_id;
  if v_selected is not null then
    v_fee := (v_selected ->> 'fee_cents')::integer;
    v_ship_disc := case when (v_disc ->> 'free_shipping')::boolean then v_fee else 0 end;
    v_shipping := v_fee - v_ship_disc;
  end if;

  v_taxable := v_merch + v_shipping;
  if s.tax_mode = 'inclusive' then
    v_tax := v_taxable - ((v_taxable::bigint * 10000 + (10000 + s.tax_rate_bps) / 2) / (10000 + s.tax_rate_bps))::integer;
    v_total := v_taxable;
  else
    v_tax := private.apply_bps(v_taxable, s.tax_rate_bps);
    v_total := v_taxable + v_tax;
  end if;

  if s.stripe_enabled then v_providers := v_providers || 'stripe'::text; end if;
  if p_profile_id is not null then
    select coalesce(a.cod_allowed, g.cod_allowed, true) into v_cod
      from public.profiles p
      left join public.account_delivery_settings a on a.profile_id = p.id
      left join public.group_delivery_settings g on g.customer_group_id = p.customer_group_id
     where p.id = p_profile_id;
  end if;
  if s.cod_enabled and coalesce(v_cod, true) then v_providers := v_providers || 'cod'::text; end if;

  return jsonb_build_object(
    'currency', s.currency,
    'items', (select coalesce(jsonb_agg(l || jsonb_build_object(
                 'line_subtotal_cents', (l ->> 'unit_price_cents')::integer * (l ->> 'qty')::integer,
                 'discount_cents', coalesce((v_disc -> 'line_discounts' ->> (l ->> 'variant_id'))::integer, 0)) order by o), '[]'::jsonb)
                from jsonb_array_elements(v_all) with ordinality t(l, o)),
    'item_count', (select coalesce(sum((l ->> 'qty')::integer), 0) from jsonb_array_elements(v_lines) l),
    'weight_g', v_weight,
    'subtotal_cents', v_subtotal,
    'discount_cents', (v_disc ->> 'discount_cents')::integer,
    'discounts', v_disc -> 'applied',
    'discount_code', v_disc -> 'code',
    'discount_code_status', v_disc -> 'code_status',
    'free_shipping', (v_disc ->> 'free_shipping')::boolean,
    'address', p_address,
    'address_complete', private.address_is_complete(p_address),
    'delivery_methods', v_methods,
    'default_delivery_method_id', private.default_delivery_method(p_profile_id, v_methods),
    'delivery_method_id', v_selected -> 'id',
    'delivery_method', v_selected,
    'slot_ok', v_selected is not null and (not (v_selected ->> 'requires_slot')::boolean
               or exists (select 1 from jsonb_array_elements(v_selected -> 'slots') x where (x ->> 'id')::uuid = p_slot_id)),
    'pickup_ok', v_selected is not null and (v_selected ->> 'type' <> 'pickup'
               or exists (select 1 from jsonb_array_elements(v_selected -> 'pickup_locations') x where (x ->> 'id')::uuid = p_pickup_location_id)),
    'shipping_fee_cents', v_fee,
    'shipping_discount_cents', v_ship_disc,
    'shipping_cents', v_shipping,
    'tax_mode', s.tax_mode,
    'tax_cents', v_tax,
    'total_cents', v_total,
    'payment_providers', to_jsonb(v_providers),
    'problems', v_problems);
end;
$$;
revoke all on function private.compute_quote(uuid, uuid, jsonb, uuid, uuid, uuid, text, text) from public;

-- Checkout page: price the caller's cart for an address and choices.
create or replace function public.checkout_quote(
  p_cart_token uuid default null,
  p_address jsonb default null,
  p_address_id uuid default null,
  p_delivery_method_id uuid default null,
  p_delivery_slot_id uuid default null,
  p_pickup_location_id uuid default null,
  p_discount_code text default null,
  p_contact jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r     record;
  v_uid uuid := auth.uid();
begin
  select * into r from private.resolve_cart(p_cart_token, false);
  return private.compute_quote(
    r.cart_id, v_uid, private.address_snapshot(v_uid, p_address_id, p_address),
    p_delivery_method_id, p_delivery_slot_id, p_pickup_location_id,
    p_discount_code, private.customer_key(v_uid, p_contact))
    || jsonb_build_object('token', r.token, 'merged', r.merged);
end;
$$;

-- The spec's resolver (section 6), for staff tools and the account page:
-- methods available to a customer for one of their saved addresses and their cart.
create or replace function public.get_available_delivery_methods(
  p_profile_id uuid, p_address_id uuid, p_cart_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_address jsonb;
begin
  if not (p_profile_id = auth.uid() or private.has_permission('customers.read')) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_cart_id is not null and not exists (select 1 from public.carts c where c.id = p_cart_id and c.profile_id = p_profile_id) then
    raise exception 'cart does not belong to this customer' using errcode = '42501';
  end if;
  v_address := private.address_snapshot(p_profile_id, p_address_id, null);
  if v_address is null then
    raise exception 'address does not belong to this customer' using errcode = '42501';
  end if;
  return private.compute_quote(p_cart_id, p_profile_id, v_address, null, null, null, null, p_profile_id::text) -> 'delivery_methods';
end;
$$;

-- -----------------------------------------------------------------------------
-- place_order (spec §9): one transaction.
--
--  1. Idempotency: an advisory lock on the key serialises retries; a key that
--     already made an order returns that order (same cart/customer only).
--  2. Lock the cart, check the customer isn't blocked, snapshot address/contact.
--  3. Recompute the quote server-side and validate every choice against it.
--     If the total differs from what the shopper confirmed: `price_changed`.
--  4. Create the order, items (price/title snapshots), payment row, events.
--  5. Book the slot, count discount usage, then reserve stock last (the hot
--     rows), each with a conditional UPDATE that fails instead of overselling.
--     Locks are always taken in the same order: slot, discounts (by id), stock
--     (by variant, then location), so concurrent orders can't deadlock.
--  6. Empty the cart.
--
-- Any failure rolls everything back (the order number sequence may skip).
-- -----------------------------------------------------------------------------
create or replace function private.order_result(o public.orders, p_replayed boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'order_id', o.id,
    'order_number', o.order_number,
    'display_number', coalesce((select s.order_number_prefix from public.store_settings s limit 1), '') || o.order_number,
    'access_token', o.access_token,
    'status', o.status,
    'payment_status', o.payment_status,
    'payment_provider', o.payment_provider,
    'total_cents', o.total_cents,
    'currency', o.currency,
    'replayed', p_replayed);
$$;
revoke all on function private.order_result(public.orders, boolean) from public;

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
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := auth.uid();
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
  if v_uid is not null then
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
                             'delivery_method', v_method ->> 'name'),
          true, v_uid, v_rid);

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

-- -----------------------------------------------------------------------------
-- Cancellation and expiry
-- -----------------------------------------------------------------------------
-- Cancels an order and gives back everything it held: stock reservations, the
-- delivery slot and discount usage. Same lock order as place_order. Skips an
-- order another transaction is working on (returns false; callers retry).
create or replace function private.cancel_order_internal(p_order_id uuid, p_reason text, p_actor uuid default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  r record;
begin
  select * into o from public.orders where id = p_order_id for update skip locked;
  if not found or o.status in ('cancelled', 'completed') then
    return false;
  end if;

  if o.delivery_slot_id is not null then
    update public.delivery_slots set booked = booked - 1 where id = o.delivery_slot_id and booked > 0;
  end if;
  for r in select discount_id from public.discount_redemptions where order_id = o.id order by discount_id loop
    update public.discounts set usage_count = greatest(usage_count - 1, 0) where id = r.discount_id;
  end loop;
  delete from public.discount_redemptions where order_id = o.id;

  for r in
    select variant_id, location_id, sum(qty)::integer as qty
      from public.inventory_reservations where order_id = o.id
     group by variant_id, location_id
     order by variant_id, location_id
  loop
    update public.inventory_levels set reserved = greatest(reserved - r.qty, 0)
     where variant_id = r.variant_id and location_id = r.location_id;
  end loop;
  delete from public.inventory_reservations where order_id = o.id;

  update public.payments set status = 'cancelled'
   where order_id = o.id and status in ('pending', 'requires_action', 'failed');
  update public.orders
     set status = 'cancelled', cancelled_at = now(), fulfillment_status = 'cancelled',
         payment_status = case when payment_status in ('pending', 'failed', 'authorized') then 'voided' else payment_status end
   where id = o.id;
  insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
  values (o.id, 'order.cancelled', jsonb_build_object('reason', p_reason), true, p_actor,
          left(private.request_header('x-request-id'), 100));
  return true;
end;
$$;
revoke all on function private.cancel_order_internal(uuid, text, uuid) from public;

-- Card orders whose payment didn't complete in time (store_settings.
-- reservation_ttl_minutes) are cancelled and their stock released. pg_cron, every minute.
create or replace function private.expire_unpaid_orders(p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  r       record;
begin
  for r in
    select distinct o.id
      from public.inventory_reservations ir
      join public.orders o on o.id = ir.order_id
     where ir.expires_at < now()
       and o.status = 'pending' and o.payment_provider = 'stripe'
       and o.payment_status in ('pending', 'failed')
     limit p_limit
  loop
    if private.cancel_order_internal(r.id, 'payment_timeout') then
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function private.expire_unpaid_orders(integer) from public;

-- Abandoned guest carts: 30 days untouched (account carts are kept).
create or replace function private.purge_guest_carts()
returns integer
language sql
security definer
set search_path = ''
as $$
  with d as (
    delete from public.carts
     where profile_id is null and updated_at < now() - interval '30 days'
    returning 1)
  select count(*)::integer from d;
$$;
revoke all on function private.purge_guest_carts() from public;

-- -----------------------------------------------------------------------------
-- Order confirmation / tracking and payment attachment (access token = capability)
-- -----------------------------------------------------------------------------
create or replace function public.order_lookup(p_order_id uuid, p_access_token uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.order_result(o, false) || jsonb_build_object(
    'placed_at', o.placed_at,
    'fulfillment_status', o.fulfillment_status,
    'contact_email', o.contact_email,
    'contact_phone', o.contact_phone,
    'shipping_address', o.shipping_address,
    'delivery_method', o.delivery_method_snapshot,
    'subtotal_cents', o.subtotal_cents,
    'discount_cents', o.discount_cents,
    'shipping_cents', o.shipping_cents,
    'tax_cents', o.tax_cents,
    'discount_codes', to_jsonb(o.discount_codes),
    'items', (select coalesce(jsonb_agg(jsonb_build_object(
                'title', oi.title, 'variant_title', oi.variant_title, 'sku', oi.sku, 'qty', oi.qty,
                'unit_price_cents', oi.unit_price_cents, 'discount_cents', oi.discount_cents) order by oi.created_at, oi.id), '[]'::jsonb)
                from public.order_items oi where oi.order_id = o.id),
    'events', (select coalesce(jsonb_agg(jsonb_build_object('type', e.type, 'at', e.created_at, 'payload', e.payload)
                order by e.created_at), '[]'::jsonb)
                from public.order_events e where e.order_id = o.id and e.is_public),
    'payment', (select jsonb_build_object('provider', p.provider, 'status', p.status, 'provider_ref', p.provider_ref)
                  from public.payments p where p.order_id = o.id order by p.created_at desc limit 1),
    'payment_expires_at', (select min(ir.expires_at) from public.inventory_reservations ir
                            where ir.order_id = o.id and ir.expires_at <> 'infinity'))
    from public.orders o
   where o.id = p_order_id and o.access_token = p_access_token;
$$;

-- Records the Stripe PaymentIntent created for an order (by the storefront
-- server). First write wins; returns the reference that is stored. The webhook
-- still checks amount, currency and metadata before marking anything paid.
create or replace function public.checkout_attach_payment(p_order_id uuid, p_access_token uuid, p_provider_ref text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref text;
begin
  if p_provider_ref is null or p_provider_ref !~ '^pi_[A-Za-z0-9_]{6,200}$' then
    perform private.checkout_error('invalid_request', '{"field":"provider_ref"}');
  end if;
  select p.provider_ref into v_ref
    from public.payments p join public.orders o on o.id = p.order_id
   where o.id = p_order_id and o.access_token = p_access_token and p.provider = 'stripe'
   order by p.created_at desc limit 1
     for update of p;
  if not found then
    perform private.checkout_error('order_not_found');
  end if;
  if v_ref is null then
    update public.payments set provider_ref = p_provider_ref
     where order_id = p_order_id and provider = 'stripe' and provider_ref is null;
    v_ref := p_provider_ref;
  end if;
  return v_ref;
end;
$$;

-- -----------------------------------------------------------------------------
-- Payment webhooks: verified by the stripe-webhook edge function, stored once
-- (webhook_events unique (provider, event_id)), queued, then applied by
-- pg_cron with retries/backoff and a dead-letter queue (pgmq archive).
-- -----------------------------------------------------------------------------
select pgmq.create('payment_events');

create or replace function public.webhook_ingest(p_provider text, p_event_id text, p_type text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.webhook_events (provider, event_id, type, payload)
  values (p_provider, p_event_id, coalesce(p_type, ''), p_payload)
  on conflict (provider, event_id) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('duplicate', true);
  end if;
  perform pgmq.send('payment_events', jsonb_build_object(
    'webhook_event_id', v_id, 'request_id', left(private.request_header('x-request-id'), 100)));
  return jsonb_build_object('duplicate', false, 'id', v_id);
end;
$$;
revoke all on function public.webhook_ingest(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.webhook_ingest(text, text, text, jsonb) to service_role;

-- Applies one Stripe event. Idempotent: replays and out-of-order delivery leave
-- the order in the right state (a later `payment_failed` never undoes `paid`).
-- Raises when the payment isn't known yet (the webhook can beat the storefront
-- attaching the PaymentIntent); the queue retries.
create or replace function private.apply_stripe_event(p_type text, p_payload jsonb, p_request_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_obj     jsonb := p_payload -> 'data' -> 'object';
  v_pi      text := v_obj ->> 'id';
  v_meta_id uuid;
  v_pay     public.payments;
  o         public.orders;
  v_amount  integer;
begin
  if p_type not in ('payment_intent.succeeded', 'payment_intent.payment_failed', 'payment_intent.canceled') then
    return;
  end if;
  begin
    v_meta_id := (v_obj -> 'metadata' ->> 'order_id')::uuid;
  exception when others then
    v_meta_id := null;
  end;

  select * into v_pay from public.payments where provider = 'stripe' and provider_ref = v_pi for update;
  if not found and v_meta_id is not null then
    select * into v_pay from public.payments
     where order_id = v_meta_id and provider = 'stripe' and provider_ref is null
     order by created_at desc limit 1 for update;
    if found then
      update public.payments set provider_ref = v_pi where id = v_pay.id;
    end if;
  end if;
  if v_pay.id is null then
    raise exception 'payment for % not found yet', v_pi;
  end if;
  select * into o from public.orders where id = v_pay.order_id for update;

  if v_meta_id is not null and v_meta_id <> o.id then
    insert into public.order_events (order_id, type, payload, request_id)
    values (o.id, 'payment.mismatch', jsonb_build_object('payment_intent', v_pi, 'metadata_order_id', v_meta_id), p_request_id);
    return;
  end if;

  if p_type = 'payment_intent.succeeded' then
    if v_pay.status = 'succeeded' then return; end if;
    v_amount := coalesce((v_obj ->> 'amount_received')::integer, (v_obj ->> 'amount')::integer);
    if v_amount is distinct from o.total_cents or upper(v_obj ->> 'currency') is distinct from o.currency then
      insert into public.order_events (order_id, type, payload, request_id)
      values (o.id, 'payment.mismatch', jsonb_build_object('payment_intent', v_pi, 'amount', v_amount,
              'currency', v_obj ->> 'currency', 'expected', o.total_cents), p_request_id);
      return;
    end if;
    update public.payments set status = 'succeeded', raw = v_obj where id = v_pay.id;
    if o.status = 'cancelled' then
      -- Paid after the order expired: the stock may be gone. Staff refund it.
      update public.orders set payment_status = 'paid' where id = o.id;
      insert into public.order_events (order_id, type, payload, request_id)
      values (o.id, 'payment.received_after_cancellation', jsonb_build_object('payment_intent', v_pi, 'action', 'refund'), p_request_id);
    else
      update public.orders
         set payment_status = 'paid', status = case when status = 'pending' then 'confirmed' else status end
       where id = o.id;
      update public.inventory_reservations set expires_at = 'infinity' where order_id = o.id;
      insert into public.order_events (order_id, type, payload, is_public, request_id)
      values (o.id, 'payment.succeeded', jsonb_build_object('amount_cents', v_amount), true, p_request_id);
    end if;

  elsif p_type = 'payment_intent.payment_failed' then
    if v_pay.status not in ('pending', 'requires_action', 'failed') then return; end if;
    update public.payments set status = 'failed', raw = v_obj where id = v_pay.id;
    update public.orders set payment_status = 'failed' where id = o.id and payment_status = 'pending';
    insert into public.order_events (order_id, type, payload, is_public, request_id)
    values (o.id, 'payment.failed', jsonb_build_object('message', left(v_obj -> 'last_payment_error' ->> 'message', 300)), true, p_request_id);

  elsif p_type = 'payment_intent.canceled' then
    if v_pay.status = 'succeeded' then return; end if;
    update public.payments set status = 'cancelled', raw = v_obj where id = v_pay.id;
    if o.status = 'pending' then
      perform private.cancel_order_internal(o.id, 'payment_cancelled');
    end if;
  end if;
end;
$$;
revoke all on function private.apply_stripe_event(text, jsonb, text) from public;

create or replace function private.process_payment_events(p_batch integer default 50)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  m       record;
  ev      public.webhook_events;
  v_count integer := 0;
begin
  for m in select * from pgmq.read('payment_events', 60, p_batch) loop
    begin
      select * into ev from public.webhook_events where id = (m.message ->> 'webhook_event_id')::uuid for update;
      if found and ev.processed_at is null then
        if ev.provider = 'stripe' then
          perform private.apply_stripe_event(ev.type, ev.payload, m.message ->> 'request_id');
        end if;
        update public.webhook_events set processed_at = now(), attempts = attempts + 1, error = null where id = ev.id;
      end if;
      perform pgmq.delete('payment_events', m.msg_id);
      v_count := v_count + 1;
    exception when others then
      update public.webhook_events set attempts = attempts + 1, error = left(sqlerrm, 500)
       where id = (m.message ->> 'webhook_event_id')::uuid;
      if m.read_ct >= 8 then
        perform pgmq.archive('payment_events', m.msg_id); -- dead letter
      else
        perform pgmq.set_vt('payment_events', m.msg_id, least(600, 10 * power(2, m.read_ct - 1)::integer));
      end if;
    end;
  end loop;
  return v_count;
end;
$$;
revoke all on function private.process_payment_events(integer) from public;

-- Only run when there is work (cheap check every 5 seconds).
create or replace function private.drain_payment_events()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from pgmq.q_payment_events where vt <= now()) then
    perform private.process_payment_events();
  end if;
end;
$$;
revoke all on function private.drain_payment_events() from public;

select cron.schedule('process-payment-events', '5 seconds', 'select private.drain_payment_events()');
select cron.schedule('expire-unpaid-orders', '* * * * *', 'select private.expire_unpaid_orders()');
select cron.schedule('purge-guest-carts', '40 4 * * *', 'select private.purge_guest_carts()');

-- -----------------------------------------------------------------------------
-- Grants: shoppers (guest or signed in) reach checkout only through these RPCs.
-- -----------------------------------------------------------------------------
revoke all on function public.cart_view(uuid) from public;
revoke all on function public.cart_update(uuid, integer, text, uuid) from public;
revoke all on function public.checkout_quote(uuid, jsonb, uuid, uuid, uuid, uuid, text, jsonb) from public;
revoke all on function public.place_order(uuid, text, uuid, integer, uuid, jsonb, uuid, uuid, uuid, text, jsonb, text) from public;
revoke all on function public.order_lookup(uuid, uuid) from public;
revoke all on function public.checkout_attach_payment(uuid, uuid, text) from public;
revoke all on function public.get_available_delivery_methods(uuid, uuid, uuid) from public, anon;
grant execute on function public.cart_view(uuid) to anon, authenticated;
grant execute on function public.cart_update(uuid, integer, text, uuid) to anon, authenticated;
grant execute on function public.checkout_quote(uuid, jsonb, uuid, uuid, uuid, uuid, text, jsonb) to anon, authenticated;
grant execute on function public.place_order(uuid, text, uuid, integer, uuid, jsonb, uuid, uuid, uuid, text, jsonb, text) to anon, authenticated;
grant execute on function public.order_lookup(uuid, uuid) to anon, authenticated;
grant execute on function public.checkout_attach_payment(uuid, uuid, text) to anon, authenticated;
grant execute on function public.get_available_delivery_methods(uuid, uuid, uuid) to authenticated;

select private.ensure_updated_at_triggers();
select private.harden_grants();
