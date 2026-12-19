-- Phase 4: carts, delivery resolution, discounts, tax, place_order,
-- cancellation/expiry, payment webhooks.
begin;
\ir _helpers.psql
select no_plan();

-- ------------------------------------------------------------------ helpers
create table tests.vars (k text primary key, v text not null);
grant select on tests.vars to anon, authenticated;
create or replace function tests.v(p_k text) returns text language sql stable as $$ select v from tests.vars where k = p_k $$;
create or replace function tests.set(p_k text, p_v text) returns void language sql security definer as $$
  insert into tests.vars values (p_k, p_v) on conflict (k) do update set v = excluded.v $$;

create or replace function tests.addr(p_name text) returns jsonb language sql immutable as $$
  select case p_name
    when 'sf'     then '{"full_name":"Test Buyer","line1":"1 Main St","city":"San Francisco","region":"CA","postal_code":"94103","country":"US"}'
    when 'la'     then '{"full_name":"Test Buyer","line1":"2 Sun Ave","city":"Los Angeles","region":"CA","postal_code":"90001","country":"US"}'
    when 'paris'  then '{"full_name":"Test Buyer","line1":"3 Rue X","city":"Paris","postal_code":"75001","country":"FR"}'
    when 'tokyo'  then '{"full_name":"Test Buyer","line1":"4 Chome","city":"Tokyo","postal_code":"100-0001","country":"JP"}'
    when 'nocity' then '{"full_name":"Test Buyer","line1":"1 Main St","region":"CA","postal_code":"94103","country":"US"}'
  end::jsonb $$;

create or replace function tests.method(p_code text) returns uuid language sql stable as $$
  select id from public.delivery_methods where code = p_code $$;

create or replace function tests.quote(p_token text, p_addr text, p_method text default null, p_code text default null,
                                       p_slot uuid default null, p_pickup uuid default null) returns jsonb language sql as $$
  select public.checkout_quote(p_cart_token => p_token::uuid, p_address => tests.addr(p_addr),
    p_delivery_method_id => tests.method(p_method), p_delivery_slot_id => p_slot, p_pickup_location_id => p_pickup,
    p_discount_code => p_code, p_contact => '{"email":"buyer@example.com"}') $$;

create or replace function tests.method_codes(q jsonb) returns text[] language sql immutable as $$
  select coalesce(array_agg(m ->> 'code' order by m ->> 'code'), '{}') from jsonb_array_elements(q -> 'delivery_methods') m $$;

create or replace function tests.fee(q jsonb, p_code text) returns integer language sql immutable as $$
  select (m ->> 'fee_cents')::integer from jsonb_array_elements(q -> 'delivery_methods') m where m ->> 'code' = p_code $$;

-- Places an order with sensible defaults; the expected total comes from a fresh quote.
create or replace function tests.place(
  p_key text, p_provider text, p_method text, p_token text default null, p_addr text default 'sf',
  p_code text default null, p_slot uuid default null, p_pickup uuid default null,
  p_contact jsonb default '{"email":"buyer@example.com"}', p_expected integer default null) returns jsonb language sql as $$
  select public.place_order(
    p_idempotency_key => p_key::uuid, p_payment_provider => p_provider, p_delivery_method_id => tests.method(p_method),
    p_expected_total_cents => coalesce(p_expected, (public.checkout_quote(
      p_cart_token => p_token::uuid, p_address => tests.addr(p_addr), p_delivery_method_id => tests.method(p_method),
      p_delivery_slot_id => p_slot, p_pickup_location_id => p_pickup, p_discount_code => p_code, p_contact => p_contact) ->> 'total_cents')::integer),
    p_cart_token => p_token::uuid, p_address => tests.addr(p_addr), p_delivery_slot_id => p_slot,
    p_pickup_location_id => p_pickup, p_discount_code => p_code, p_contact => p_contact) $$;

-- Adds to a guest cart and returns its token.
create or replace function tests.guest_cart(p_variant text, p_qty integer, p_token text default null) returns text language sql as $$
  select public.cart_update(p_variant_id => tests.v(p_variant)::uuid, p_qty => p_qty, p_cart_token => p_token::uuid) ->> 'token' $$;

create or replace function tests.stripe_event(p_id text, p_type text, p_pi text, p_amount integer, p_order uuid) returns jsonb language sql as $$
  select jsonb_build_object('id', p_id, 'type', p_type, 'data', jsonb_build_object('object', jsonb_build_object(
    'id', p_pi, 'object', 'payment_intent', 'amount', p_amount, 'amount_received', p_amount, 'currency', 'usd',
    'metadata', jsonb_build_object('order_id', p_order), 'last_payment_error', jsonb_build_object('message', 'Card declined')))) $$;

create or replace function tests.ingest(p_event jsonb) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v := public.webhook_ingest('stripe', p_event ->> 'id', p_event ->> 'type', p_event);
  perform tests.as_postgres();
  return v;
end $$;

grant usage on schema tests to service_role;
grant execute on all functions in schema tests to anon, authenticated, service_role;

-- ------------------------------------------------------------------ fixtures
select id as loc from public.inventory_locations where is_active order by code limit 1 \gset
insert into public.categories (id, name, slug) values ('00000000-0000-0000-0000-0000000c5001', 'T5 Cat', 't5-cat');
insert into public.products (id, slug, title, status) values
  ('00000000-0000-0000-0000-0000000a5001', 't5-lamp', 'T5 Lamp', 'active'),
  ('00000000-0000-0000-0000-0000000a5002', 't5-chair', 'T5 Chair', 'active'),
  ('00000000-0000-0000-0000-0000000a5003', 't5-draft', 'T5 Draft', 'draft');
insert into public.product_categories (product_id, category_id) values ('00000000-0000-0000-0000-0000000a5002', '00000000-0000-0000-0000-0000000c5001');
insert into public.product_variants (id, product_id, sku, title, price_cents, weight_g) values
  ('00000000-0000-0000-0000-0000000b5001', '00000000-0000-0000-0000-0000000a5001', 'T5-LAMP', 'Lamp', 1000, 500),
  ('00000000-0000-0000-0000-0000000b5002', '00000000-0000-0000-0000-0000000a5001', 'T5-LAMP-XL', 'Lamp XL', 3000, 25000),
  ('00000000-0000-0000-0000-0000000b5003', '00000000-0000-0000-0000-0000000a5002', 'T5-CHAIR', 'Chair', 5000, 1000),
  ('00000000-0000-0000-0000-0000000b5004', '00000000-0000-0000-0000-0000000a5003', 'T5-DRAFT', 'Draft', 100, 10);
insert into public.inventory_levels (variant_id, location_id, on_hand) values
  ('00000000-0000-0000-0000-0000000b5001', :'loc', 5),
  ('00000000-0000-0000-0000-0000000b5002', :'loc', 10),
  ('00000000-0000-0000-0000-0000000b5003', :'loc', 10);
select tests.set('v1', '00000000-0000-0000-0000-0000000b5001'), tests.set('v2', '00000000-0000-0000-0000-0000000b5002'),
       tests.set('v3', '00000000-0000-0000-0000-0000000b5003'), tests.set('draft', '00000000-0000-0000-0000-0000000b5004');
update public.store_settings set tax_rate_bps = 0, tax_mode = 'exclusive', card_enabled = true, cod_enabled = true;

select tests.create_user('t5-retail@example.com') as u_retail \gset
select tests.create_user('t5-wholesale@example.com') as u_wholesale \gset
select tests.create_user('t5-vip@example.com') as u_vip \gset
update public.profiles set customer_group_id = (select id from public.customer_groups where name = 'Wholesale') where id = :'u_wholesale';
update public.profiles set customer_group_id = (select id from public.customer_groups where name = 'VIP') where id = :'u_vip';
insert into public.addresses (id, profile_id, full_name, line1, city, region, postal_code, country) values
  ('00000000-0000-0000-0000-0000000ad501', :'u_retail', 'Retail Buyer', '1 Main St', 'San Francisco', 'CA', '94103', 'US'),
  ('00000000-0000-0000-0000-0000000ad502', :'u_vip', 'VIP Buyer', '9 Bay St', 'Oakland', 'CA', '94607', 'US');

-- ------------------------------------------------------------------ carts (guest)
select tests.as_anon();
select tests.set('g1', tests.guest_cart('v1', 1));
select ok(tests.v('g1') is not null, 'first add creates a guest cart and returns its token');
select is((public.cart_update(tests.v('v1')::uuid, 1, 'add', tests.v('g1')::uuid) ->> 'item_count')::int, 2, 'add increments the quantity');
select is((public.cart_update(tests.v('v1')::uuid, 5, 'set', tests.v('g1')::uuid) ->> 'item_count')::int, 5, 'set replaces the quantity');
select is((public.cart_update(tests.v('v1')::uuid, 0, 'set', tests.v('g1')::uuid) ->> 'item_count')::int, 0, 'set 0 removes the line');
select throws_ok($$ select public.cart_update(tests.v('draft')::uuid, 1) $$, 'P0001', 'item_unavailable', 'draft products cannot be added');
select throws_ok($$ select public.cart_update(tests.v('v1')::uuid, 1000) $$, 'P0001', 'invalid_quantity', 'quantity is capped at 999');
select is(jsonb_array_length(public.cart_view(gen_random_uuid()) -> 'items'), 0, 'an unknown token is an empty cart');
select is((select count(*) from public.carts)::int, 0, 'guests cannot read cart rows directly');

-- ------------------------------------------------------------------ delivery resolution
select tests.set('g2', tests.guest_cart('v1', 2));     -- 2 x 1000, 1 kg
select tests.set('q', tests.quote(tests.v('g2'), 'sf')::text);
select ok(tests.method_codes(tests.v('q')::jsonb) @> array['express','freight','local_courier','pickup','scheduled','standard'],
  'Bay Area address gets the local methods too');
select is(tests.fee(tests.v('q')::jsonb, 'standard'), 599, 'base fee below the free-shipping threshold');
select is(tests.fee(tests.v('q')::jsonb, 'local_courier'), 899, 'local courier base fee');
select ok(jsonb_array_length((select m -> 'slots' from jsonb_array_elements(tests.v('q')::jsonb -> 'delivery_methods') m
  where m ->> 'code' = 'scheduled')) > 0, 'scheduled delivery lists bookable slots');
select is(tests.method_codes(tests.quote(tests.v('g2'), 'la')), array['express','freight','standard'], 'outside the Bay Area: zone-wide methods only');
select is(tests.fee(tests.quote(tests.v('g2'), 'paris'), 'standard'), 1999, 'zone fee override (Europe)');
select is(tests.method_codes(tests.quote(tests.v('g2'), 'tokyo')), '{}'::text[], 'no zone serves the address: no methods');
select is((tests.quote(tests.v('g2'), 'sf') ->> 'address_complete')::boolean, true, 'complete address is reported');

select tests.set('g_heavy', tests.guest_cart('v2', 1)); -- 25 kg
select ok(not tests.method_codes(tests.quote(tests.v('g_heavy'), 'sf')) && array['express','same_day'], 'weight limit removes light-parcel methods');
select ok('standard' = any (tests.method_codes(tests.quote(tests.v('g_heavy'), 'sf'))), 'standard still takes 25 kg');
select public.cart_update(tests.v('v2')::uuid, 2, 'set', tests.v('g_heavy')::uuid);
select ok(not ('standard' = any (tests.method_codes(tests.quote(tests.v('g_heavy'), 'sf')))), 'standard refuses 50 kg');
select ok('freight' = any (tests.method_codes(tests.quote(tests.v('g_heavy'), 'sf'))), 'freight takes 50 kg');

select tests.set('g_big', tests.guest_cart('v3', 2));   -- 10,000 subtotal
select is(tests.fee(tests.quote(tests.v('g_big'), 'sf'), 'standard'), 0, 'free over the method threshold');

-- Configuration changes (as postgres)
select tests.as_postgres();
update public.delivery_methods set config = config || jsonb_build_object('excluded_product_ids', jsonb_build_array('00000000-0000-0000-0000-0000000a5001'))
 where code = 'express';
select tests.as_anon();
select ok(not ('express' = any (tests.method_codes(tests.quote(tests.v('g2'), 'sf')))), 'cart rule: excluded product removes the method');
select tests.as_postgres();
update public.delivery_methods set config = config - 'excluded_product_ids' where code = 'express';
update public.delivery_slots set booked = capacity where method_id = tests.method('scheduled');
update public.delivery_methods set is_active = false where code = 'local_courier';
update public.delivery_method_zones set is_available = false
 where method_id = tests.method('standard') and zone_id = (select id from public.delivery_zones where name = 'US - Bay Area');
select tests.as_anon();
select ok(not ('scheduled' = any (tests.method_codes(tests.quote(tests.v('g2'), 'sf')))), 'fully booked slots remove the method');
select ok(not ('local_courier' = any (tests.method_codes(tests.quote(tests.v('g2'), 'sf')))), 'inactive methods are not offered');
select ok(not ('standard' = any (tests.method_codes(tests.quote(tests.v('g2'), 'sf')))), 'most specific zone decides (Bay Area says no)');
select ok('standard' = any (tests.method_codes(tests.quote(tests.v('g2'), 'la'))), 'the wider zone still serves elsewhere');
select tests.as_postgres();
update public.delivery_slots set booked = 0 where method_id = tests.method('scheduled');
update public.delivery_methods set is_active = true where code = 'local_courier';
update public.delivery_method_zones set is_available = true where method_id = tests.method('standard');

-- Group and account levels
select tests.authenticate_as(:'u_wholesale');
select public.cart_update(tests.v('v1')::uuid, 2);
select is(tests.method_codes(tests.quote(null, 'sf')), array['freight','pickup'], 'group allow-list (Wholesale: freight + pickup)');
select is((tests.quote(null, 'sf') ->> 'subtotal_cents')::int, 1800, 'group price: Wholesale pays 10% less');
select ok(not (tests.quote(null, 'sf') -> 'payment_providers' ? 'cod'), 'group blocks Cash on Delivery');
select tests.authenticate_as(:'u_vip');
select public.cart_update(tests.v('v1')::uuid, 3);
select is((select max((m ->> 'fee_cents')::int) from jsonb_array_elements(tests.quote(null, 'sf') -> 'delivery_methods') m), 0,
  'group free shipping (VIP): every fee is 0');
select tests.as_postgres();
insert into public.account_delivery_settings (profile_id, allowed_method_ids, fee_override_cents, cod_allowed)
values (:'u_retail', array[tests.method('pickup')], null, false);
select tests.authenticate_as(:'u_retail');
select public.cart_update(tests.v('v1')::uuid, 1);
select is(tests.method_codes(tests.quote(null, 'sf')), array['pickup'], 'account allow-list overrides everything (Pickup only)');
select is(tests.quote(null, 'sf') -> 'payment_providers', '["stripe"]'::jsonb, 'account blocks Cash on Delivery');
select tests.as_postgres();
update public.account_delivery_settings set allowed_method_ids = null, fee_override_cents = 123, cod_allowed = null where profile_id = :'u_retail';
select tests.authenticate_as(:'u_retail');
select is(tests.fee(tests.quote(null, 'sf'), 'express'), 123, 'account fee override beats zone and base fees');
select ok(jsonb_array_length(public.get_available_delivery_methods(:'u_retail', '00000000-0000-0000-0000-0000000ad501')) > 0,
  'get_available_delivery_methods: own saved address');
select throws_ok(format($$ select public.get_available_delivery_methods(%L, '00000000-0000-0000-0000-0000000ad502') $$, :'u_retail'),
  '42501', null, 'get_available_delivery_methods: another customer''s address is refused');
select throws_ok(format($$ select public.get_available_delivery_methods(%L, '00000000-0000-0000-0000-0000000ad502') $$, :'u_vip'),
  '42501', null, 'get_available_delivery_methods: another customer''s data is refused');
select tests.as_postgres();
delete from public.account_delivery_settings where profile_id = :'u_retail';

-- ------------------------------------------------------------------ discounts and tax
select tests.as_anon();
select is(tests.quote(tests.v('g2'), 'sf', 'standard', 'NOPE') ->> 'discount_code_status', 'invalid', 'unknown code');
select is(tests.quote(tests.v('g2'), 'sf', 'standard', 'save5') ->> 'discount_code_status', 'min_subtotal', 'minimum subtotal not reached');
select is(tests.quote(tests.v('g2'), 'sf', 'standard', ' welcome10 ') ->> 'discount_cents', '200', 'percent code, case and spaces ignored');
select is(tests.quote(tests.v('g_big'), 'sf', 'standard', 'SAVE5') ->> 'discount_cents', '500', 'fixed code');
select tests.set('q', tests.quote(tests.v('g2'), 'sf', 'standard')::text);
select is((tests.v('q')::jsonb ->> 'total_cents')::int, 2599, 'total = subtotal + shipping (no tax)');
select tests.set('g3', tests.guest_cart('v1', 3));
select tests.set('q', tests.quote(tests.v('g3'), 'sf', 'standard', 'FREESHIP')::text);
select is(tests.v('q')::jsonb ->> 'shipping_cents', '0', 'free-shipping code zeroes shipping');
select is(tests.v('q')::jsonb ->> 'shipping_discount_cents', '599', 'and records the saving');

select tests.as_postgres();
insert into public.discounts (id, title, type, value, eligible_product_ids)
values ('00000000-0000-0000-0000-0000000d5001', 'T5 20% chairs', 'percent', 2000, array['00000000-0000-0000-0000-0000000a5002'::uuid]);
select tests.as_anon();
select tests.set('g_mix', tests.guest_cart('v1', 2));
select public.cart_update(tests.v('v3')::uuid, 1, 'add', tests.v('g_mix')::uuid); -- 2000 lamps + 5000 chair
select tests.set('q', tests.quote(tests.v('g_mix'), 'sf', 'standard', 'WELCOME10')::text);
select is(tests.v('q')::jsonb ->> 'discount_cents', '1000', 'non-stackable: the larger discount wins (20% of the chair)');
select is(tests.v('q')::jsonb ->> 'discount_code_status', 'not_combinable', 'the losing code is reported');
select tests.as_postgres();
update public.discounts set stackable = true where id = '00000000-0000-0000-0000-0000000d5001';
select tests.as_anon();
select is(tests.quote(tests.v('g_mix'), 'sf', 'standard', 'WELCOME10') ->> 'discount_cents', '1600',
  'stackable discounts apply to what is left (700 + 20% of 4500)');
select is((select sum((i ->> 'discount_cents')::int) from jsonb_array_elements(tests.quote(tests.v('g_mix'), 'sf', 'standard', 'WELCOME10') -> 'items') i)::int,
  1600, 'line discounts add up to the order discount');
select tests.as_postgres();
delete from public.discounts where id = '00000000-0000-0000-0000-0000000d5001';

select tests.authenticate_as(:'u_vip');
select is(tests.quote(null, 'sf') ->> 'subtotal_cents', '2850', 'VIP group price (5% off 3 x 1000)');
select is(tests.quote(null, 'sf') ->> 'discount_cents', '950', 'automatic buy-2-get-1 for VIP: the third unit is free');

select tests.as_postgres();
update public.discounts set ends_at = now() - interval '1 second', starts_at = now() - interval '2 days' where code = 'FREESHIP';
update public.discounts set usage_limit = usage_count + 1 where code = 'SAVE5';
select tests.as_anon();
select is(tests.quote(tests.v('g3'), 'sf', 'standard', 'FREESHIP') ->> 'discount_code_status', 'expired', 'expired code');
select tests.as_postgres();
update public.discounts set ends_at = null, starts_at = null where code = 'FREESHIP';
update public.store_settings set tax_rate_bps = 1000;
select tests.as_anon();
select is(tests.quote(tests.v('g2'), 'sf', 'standard') ->> 'tax_cents', '260', 'exclusive tax on goods + shipping, rounded half up');
select is(tests.quote(tests.v('g2'), 'sf', 'standard') ->> 'total_cents', '2859', 'exclusive tax is added');
select tests.as_postgres();
update public.store_settings set tax_mode = 'inclusive';
select tests.as_anon();
select is(tests.quote(tests.v('g2'), 'sf', 'standard') ->> 'tax_cents', '236', 'inclusive tax is the share of the total');
select is(tests.quote(tests.v('g2'), 'sf', 'standard') ->> 'total_cents', '2599', 'inclusive tax is not added');
select tests.as_postgres();
update public.store_settings set tax_rate_bps = 0, tax_mode = 'exclusive';

-- ------------------------------------------------------------------ place_order
select tests.as_anon();
select tests.set('o1', tests.place('a0000000-0000-4000-8000-000000000001', 'cod', 'standard', tests.v('g2'))::text);
select is(tests.v('o1')::jsonb ->> 'status', 'confirmed', 'Cash on Delivery order is confirmed');
select is(tests.v('o1')::jsonb ->> 'total_cents', '2599', 'order total matches the quote');
select is(jsonb_array_length(public.cart_view(tests.v('g2')::uuid) -> 'items'), 0, 'the cart is emptied');
select is(tests.place('a0000000-0000-4000-8000-000000000001', 'cod', 'standard', tests.v('g2')) ->> 'order_id',
  tests.v('o1')::jsonb ->> 'order_id', 'same idempotency key returns the same order (double click / retry)');
select is(tests.place('a0000000-0000-4000-8000-000000000001', 'cod', 'standard', tests.v('g2'), p_expected => 1) ->> 'replayed',
  'true', 'a replay is marked as such, whatever else it sends');
select throws_ok($$ select tests.place('a0000000-0000-4000-8000-000000000001', 'cod', 'standard', tests.v('g3')) $$,
  'P0001', 'idempotency_conflict', 'another cart cannot reuse the key');
select tests.as_postgres();
select is((select reserved from public.inventory_levels where variant_id = tests.v('v1')::uuid), 2, 'stock is reserved');
select is((select expires_at from public.inventory_reservations where order_id = (tests.v('o1')::jsonb ->> 'order_id')::uuid),
  'infinity'::timestamptz, 'Cash on Delivery reservations do not expire');
select is((select count(*) from public.orders where idempotency_key = 'a0000000-0000-4000-8000-000000000001')::int, 1, 'exactly one order');
select is((select string_agg(sku || 'x' || qty || '@' || unit_price_cents, ',') from public.order_items
            where order_id = (tests.v('o1')::jsonb ->> 'order_id')::uuid), 'T5-LAMPx2@1000', 'items are snapshotted');
select is((select delivery_method_snapshot ->> 'fee_cents' from public.orders where id = (tests.v('o1')::jsonb ->> 'order_id')::uuid),
  '599', 'delivery method and fee are snapshotted');
select is((select status::text || '/' || provider from public.payments where order_id = (tests.v('o1')::jsonb ->> 'order_id')::uuid),
  'pending/cod', 'a pending COD payment is recorded');
select tests.as_anon();
select is(public.order_lookup((tests.v('o1')::jsonb ->> 'order_id')::uuid, (tests.v('o1')::jsonb ->> 'access_token')::uuid) -> 'events' -> 0 ->> 'type',
  'order.placed', 'order lookup with the access token shows the timeline');
select is(public.order_lookup((tests.v('o1')::jsonb ->> 'order_id')::uuid, gen_random_uuid()), null, 'a wrong access token sees nothing');
select is((select count(*) from public.orders)::int, 0, 'guests cannot read order rows directly');

-- Refusals: nothing is written
select tests.set('g4', tests.guest_cart('v1', 3));   -- only 3 left (5 - 2 reserved)
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'cod', 'standard', tests.v('g4'), p_expected => 1) $$,
  'P0001', 'price_changed', 'a stale total is refused');
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'cod', 'standard', tests.v('g4'), p_contact => '{}') $$,
  'P0001', 'contact_required', 'guests need an email or phone');
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'cod', 'standard', tests.v('g4'), 'nocity') $$,
  'P0001', 'invalid_address', 'incomplete addresses are refused');
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'cod', 'standard', tests.v('g4'), 'tokyo', p_expected => 3000) $$,
  'P0001', 'delivery_unavailable', 'a method that does not serve the address is refused');
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'cod', 'scheduled', tests.v('g4')) $$,
  'P0001', 'slot_unavailable', 'slot methods need a bookable slot');
select public.cart_update(tests.v('v1')::uuid, 4, 'set', tests.v('g4')::uuid);
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'cod', 'standard', tests.v('g4')) $$,
  'P0001', 'out_of_stock', 'more than the available stock is refused');
select tests.as_postgres();
select is((select reserved from public.inventory_levels where variant_id = tests.v('v1')::uuid), 2, 'refused orders reserve nothing');
select is((select count(*) from public.orders where contact_email = 'buyer@example.com')::int, 1, 'refused orders leave no order behind');

-- Discount usage and per-customer limits
select tests.as_anon();
select tests.set('g5', tests.guest_cart('v3', 1));
select tests.set('o5', tests.place(gen_random_uuid()::text, 'cod', 'standard', tests.v('g5'), p_code => 'SAVE5')::text);
select tests.as_postgres();
select is((select usage_count from public.discounts where code = 'SAVE5'), (select usage_limit from public.discounts where code = 'SAVE5'),
  'redemption counts towards the usage limit');
select tests.as_anon();
select tests.set('g6', tests.guest_cart('v3', 1));
select is(tests.quote(tests.v('g6'), 'sf', 'standard', 'SAVE5') ->> 'discount_code_status', 'exhausted', 'used-up code');
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'cod', 'standard', tests.v('g6'), p_code => 'SAVE5', p_expected => 5099) $$,
  'P0001', 'discount_unavailable', 'a code the shopper can no longer use is refused, not silently dropped');
select tests.set('o6', tests.place(gen_random_uuid()::text, 'cod', 'standard', tests.v('g6'), p_code => 'WELCOME10')::text);
select tests.set('g7', tests.guest_cart('v3', 1));
select is(tests.quote(tests.v('g7'), 'sf', 'standard', 'WELCOME10') ->> 'discount_code_status', 'limit_reached',
  'per-customer limit (guest identified by email)');

-- Signed-in rules
select tests.authenticate_as(:'u_wholesale');
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'cod', 'freight') $$, 'P0001', 'payment_unavailable',
  'Cash on Delivery is refused when the group disallows it');
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'stripe', 'pickup') $$, 'P0001', 'pickup_location_required',
  'pickup needs a pickup location');
select tests.set('pickup_loc', (select id::text from public.pickup_locations limit 1));
select tests.set('o7', tests.place(gen_random_uuid()::text, 'stripe', 'pickup', p_pickup => tests.v('pickup_loc')::uuid)::text);
select is(tests.v('o7')::jsonb ->> 'status', 'pending', 'card orders wait for payment');
select tests.as_postgres();
select is((select shipping_address ->> 'pickup_location' from public.orders where id = (tests.v('o7')::jsonb ->> 'order_id')::uuid),
  'Downtown store', 'pickup orders ship to the pickup location');
select ok((select expires_at from public.inventory_reservations where order_id = (tests.v('o7')::jsonb ->> 'order_id')::uuid)
  between now() + interval '14 minutes' and now() + interval '16 minutes', 'card reservations expire after the TTL');
select is((select sum(unit_price_cents * qty) from public.order_items where order_id = (tests.v('o7')::jsonb ->> 'order_id')::uuid)::int,
  1800, 'group price is what the order charges');
-- A token issued before the block is still valid until it expires: checkout must refuse it.
select tests.authenticate_as(:'u_retail');
select set_config('role', 'postgres', true);
update public.profiles set status = 'blocked' where id = :'u_retail';
select set_config('role', 'authenticated', true);
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'cod', 'standard') $$, 'P0001', 'customer_blocked',
  'blocked customers cannot check out');
select tests.as_postgres();
update public.profiles set status = 'active' where id = :'u_retail';

-- Guest cart merge on sign-in
select tests.as_anon();
select tests.set('g8', tests.guest_cart('v3', 2));
select tests.authenticate_as(:'u_retail');
select is((public.cart_view(tests.v('g8')::uuid) ->> 'merged')::boolean, true, 'a guest cart is merged into the account cart');
select is((select (i ->> 'qty')::int from jsonb_array_elements(public.cart_view() -> 'items') i where i ->> 'sku' = 'T5-CHAIR'), 2,
  'merged lines keep their quantity');
select tests.as_postgres();
select is((select count(*) from public.carts where anonymous_token = tests.v('g8')::uuid)::int, 0, 'the guest cart is gone after merging');

-- ------------------------------------------------------------------ payments: webhooks, expiry
select tests.as_anon();
select tests.set('g9', tests.guest_cart('v2', 1));
select tests.set('slot', (select s ->> 'id' from jsonb_array_elements(tests.quote(tests.v('g9'), 'sf') -> 'delivery_methods') m,
  jsonb_array_elements(m -> 'slots') s where m ->> 'code' = 'scheduled' limit 1));
select tests.set('o9', tests.place(gen_random_uuid()::text, 'stripe', 'scheduled', tests.v('g9'), p_slot => tests.v('slot')::uuid)::text);
select is(public.checkout_attach_payment((tests.v('o9')::jsonb ->> 'order_id')::uuid, (tests.v('o9')::jsonb ->> 'access_token')::uuid, 'pi_test_order9'),
  'pi_test_order9', 'the PaymentIntent is attached');
select is(public.checkout_attach_payment((tests.v('o9')::jsonb ->> 'order_id')::uuid, (tests.v('o9')::jsonb ->> 'access_token')::uuid, 'pi_test_other1'),
  'pi_test_order9', 'first attachment wins');
select tests.as_postgres();
select is((select booked from public.delivery_slots where id = tests.v('slot')::uuid), 1, 'the slot is booked');
select tests.as_anon();
select throws_ok($$ select public.webhook_ingest('stripe', 'evt_x', 'x', '{}') $$, '42501', null, 'guests cannot ingest webhooks');
select tests.authenticate_as(:'u_vip');
select throws_ok($$ select public.webhook_ingest('stripe', 'evt_x', 'x', '{}') $$, '42501', null, 'customers cannot ingest webhooks');
select tests.as_postgres();

select tests.ingest(tests.stripe_event('evt_t5_1', 'payment_intent.succeeded', 'pi_test_order9', 1,
  (tests.v('o9')::jsonb ->> 'order_id')::uuid));
select is(private.process_payment_events(), 1, 'the queued event is processed');
select is((select payment_status::text from public.orders where id = (tests.v('o9')::jsonb ->> 'order_id')::uuid), 'pending',
  'an amount mismatch never marks the order paid');
select ok(exists (select 1 from public.order_events where order_id = (tests.v('o9')::jsonb ->> 'order_id')::uuid and type = 'payment.mismatch'),
  'the mismatch is recorded for staff');
select tests.ingest(tests.stripe_event('evt_t5_2', 'payment_intent.payment_failed', 'pi_test_order9', (tests.v('o9')::jsonb ->> 'total_cents')::int, (tests.v('o9')::jsonb ->> 'order_id')::uuid));
select private.process_payment_events();
select is((select payment_status::text from public.orders where id = (tests.v('o9')::jsonb ->> 'order_id')::uuid), 'failed', 'a failed payment is recorded');

update public.inventory_reservations set expires_at = now() - interval '1 minute' where order_id = (tests.v('o9')::jsonb ->> 'order_id')::uuid;
select is(private.expire_unpaid_orders(), 1, 'the unpaid card order expires');
select is((select status::text || '/' || payment_status::text from public.orders where id = (tests.v('o9')::jsonb ->> 'order_id')::uuid),
  'cancelled/voided', 'expired orders are cancelled and voided');
select is((select reserved from public.inventory_levels where variant_id = tests.v('v2')::uuid), 0, 'their stock is released');
select is((select booked from public.delivery_slots where id = tests.v('slot')::uuid), 0, 'their slot is released');
select is(private.expire_unpaid_orders(), 0, 'expiry is idempotent');

select tests.ingest(tests.stripe_event('evt_t5_3', 'payment_intent.succeeded', 'pi_test_order9', (tests.v('o9')::jsonb ->> 'total_cents')::int, (tests.v('o9')::jsonb ->> 'order_id')::uuid));
select private.process_payment_events();
select ok(exists (select 1 from public.order_events where order_id = (tests.v('o9')::jsonb ->> 'order_id')::uuid
  and type = 'payment.received_after_cancellation'), 'a payment after expiry is flagged for a refund');

-- Happy path on the pickup order
update public.payments set provider_ref = 'pi_test_order7' where order_id = (tests.v('o7')::jsonb ->> 'order_id')::uuid;
select tests.ingest(tests.stripe_event('evt_t5_4', 'payment_intent.succeeded', 'pi_test_order7', 1800, (tests.v('o7')::jsonb ->> 'order_id')::uuid));
select is(tests.ingest(tests.stripe_event('evt_t5_4', 'payment_intent.succeeded', 'pi_test_order7', 1800, null)) ->> 'duplicate',
  'true', 'a redelivered event is stored once');
select private.process_payment_events();
select is((select status::text || '/' || payment_status::text from public.orders where id = (tests.v('o7')::jsonb ->> 'order_id')::uuid),
  'confirmed/paid', 'a matching payment confirms the order');
select is((select expires_at from public.inventory_reservations where order_id = (tests.v('o7')::jsonb ->> 'order_id')::uuid),
  'infinity'::timestamptz, 'paid orders keep their stock');
select tests.ingest(tests.stripe_event('evt_t5_5', 'payment_intent.payment_failed', 'pi_test_order7', 1800, (tests.v('o7')::jsonb ->> 'order_id')::uuid));
select private.process_payment_events();
select is((select payment_status::text from public.orders where id = (tests.v('o7')::jsonb ->> 'order_id')::uuid), 'paid',
  'a late failure event never undoes a payment');

-- Unknown payment: retried with backoff, then dead-lettered
select tests.ingest(tests.stripe_event('evt_t5_6', 'payment_intent.succeeded', 'pi_unknown_1', 100, null));
select is(private.process_payment_events(), 0, 'an event for an unknown payment is not acknowledged');
select is((select attempts from public.webhook_events where event_id = 'evt_t5_6'), 1, 'the attempt and error are recorded');
select ok((select vt from pgmq.q_payment_events order by msg_id desc limit 1) > now(), 'and the message is hidden for a retry');

-- ------------------------------------------------------------------ Razorpay gateway
create or replace function tests.rzp_event(p_type text, p_rorder text, p_amount integer, p_order uuid, p_currency text default 'USD') returns jsonb language sql as $$
  select jsonb_build_object('entity', 'event', 'event', p_type, 'payload', jsonb_build_object(
    'payment', jsonb_build_object('entity', jsonb_build_object('id', 'pay_' || md5(p_type || p_rorder), 'entity', 'payment',
      'amount', p_amount, 'currency', p_currency, 'order_id', p_rorder, 'status', case when p_type = 'payment.failed' then 'failed' else 'captured' end,
      'notes', jsonb_build_object('order_id', p_order), 'error_description', 'Payment declined by bank')))) $$;
create or replace function tests.ingest_rzp(p_id text, p_event jsonb) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v := public.webhook_ingest('razorpay', p_id, p_event ->> 'event', p_event);
  perform tests.as_postgres();
  return v;
end $$;

select is(tests.quote(tests.guest_cart('v3', 1), 'sf') -> 'payment_providers', '["stripe", "cod"]'::jsonb, 'Stripe is the default online gateway');
update public.store_settings set card_provider = 'razorpay';
select tests.as_anon();
select tests.set('g10', tests.guest_cart('v3', 1));
select is(tests.quote(tests.v('g10'), 'sf') -> 'payment_providers', '["razorpay", "cod"]'::jsonb, 'switching the gateway changes what checkout offers');
select throws_ok($$ select tests.place(gen_random_uuid()::text, 'stripe', 'standard', tests.v('g10')) $$, 'P0001', 'payment_unavailable',
  'the switched-off gateway can no longer be used for new orders');
select tests.set('o10', tests.place(gen_random_uuid()::text, 'razorpay', 'standard', tests.v('g10'))::text);
select is(tests.v('o10')::jsonb ->> 'payment_provider', 'razorpay', 'the order records its gateway');
select throws_ok(format($$ select public.checkout_attach_payment(%L, %L, 'pi_wrong_gateway1') $$,
  tests.v('o10')::jsonb ->> 'order_id', tests.v('o10')::jsonb ->> 'access_token'), 'P0001', 'invalid_request',
  'a Stripe reference is refused for a Razorpay order');
select is(public.checkout_attach_payment((tests.v('o10')::jsonb ->> 'order_id')::uuid, (tests.v('o10')::jsonb ->> 'access_token')::uuid, 'order_TestRzp00001'),
  'order_TestRzp00001', 'the Razorpay order is attached');
select tests.as_postgres();

-- failure, wrong amount, then capture (the shopper retried on the same order)
select tests.ingest_rzp('rzp_evt_1', tests.rzp_event('payment.failed', 'order_TestRzp00001', (tests.v('o10')::jsonb ->> 'total_cents')::int, (tests.v('o10')::jsonb ->> 'order_id')::uuid));
select private.process_payment_events();
select is((select payment_status::text from public.orders where id = (tests.v('o10')::jsonb ->> 'order_id')::uuid), 'failed', 'payment.failed marks the attempt failed');
select tests.ingest_rzp('rzp_evt_2', tests.rzp_event('payment.captured', 'order_TestRzp00001', 1, (tests.v('o10')::jsonb ->> 'order_id')::uuid));
select private.process_payment_events();
select is((select payment_status::text from public.orders where id = (tests.v('o10')::jsonb ->> 'order_id')::uuid), 'failed', 'a wrong amount is not marked paid');
select ok(exists (select 1 from public.order_events where order_id = (tests.v('o10')::jsonb ->> 'order_id')::uuid and type = 'payment.mismatch'), 'and is flagged');
select tests.ingest_rzp('rzp_evt_3', tests.rzp_event('payment.captured', 'order_TestRzp00001', (tests.v('o10')::jsonb ->> 'total_cents')::int, (tests.v('o10')::jsonb ->> 'order_id')::uuid));
select is(tests.ingest_rzp('rzp_evt_3', '{"event":"payment.captured"}') ->> 'duplicate', 'true', 'Razorpay redeliveries are no-ops');
select private.process_payment_events();
select results_eq(format($$ select status::text, payment_status::text from public.orders where id = %L $$, tests.v('o10')::jsonb ->> 'order_id'),
  $$ values ('confirmed', 'paid') $$, 'payment.captured confirms the order');
select is((select raw ->> 'id' from public.payments where provider_ref = 'order_TestRzp00001'), 'pay_' || md5('payment.captured' || 'order_TestRzp00001'),
  'the Razorpay payment id is kept for refunds');
select tests.ingest_rzp('rzp_evt_4', tests.rzp_event('payment.failed', 'order_TestRzp00001', 1, (tests.v('o10')::jsonb ->> 'order_id')::uuid));
select private.process_payment_events();
select is((select payment_status::text from public.orders where id = (tests.v('o10')::jsonb ->> 'order_id')::uuid), 'paid', 'a late failure never undoes a Razorpay payment');

-- order.paid arriving before the storefront attached the order: found by notes.order_id
select tests.as_anon();
select tests.set('g11', tests.guest_cart('v3', 1));
select tests.set('o11', tests.place(gen_random_uuid()::text, 'razorpay', 'standard', tests.v('g11'))::text);
select tests.as_postgres();
select tests.ingest_rzp('rzp_evt_5', jsonb_build_object('entity', 'event', 'event', 'order.paid', 'payload', jsonb_build_object(
  'order', jsonb_build_object('entity', jsonb_build_object('id', 'order_TestRzp00002', 'amount_paid', (tests.v('o11')::jsonb ->> 'total_cents')::int,
    'currency', 'USD', 'notes', jsonb_build_object('order_id', tests.v('o11')::jsonb ->> 'order_id'))))));
select private.process_payment_events();
select is((select payment_status::text from public.orders where id = (tests.v('o11')::jsonb ->> 'order_id')::uuid), 'paid', 'order.paid works before the attach step');
select is((select provider_ref from public.payments where order_id = (tests.v('o11')::jsonb ->> 'order_id')::uuid), 'order_TestRzp00002', 'and attaches the Razorpay order');

-- Unpaid Razorpay orders expire like Stripe ones
select tests.as_anon();
select tests.set('g12', tests.guest_cart('v3', 1));
select tests.set('o12', tests.place(gen_random_uuid()::text, 'razorpay', 'standard', tests.v('g12'))::text);
select tests.as_postgres();
update public.inventory_reservations set expires_at = now() - interval '1 minute' where order_id = (tests.v('o12')::jsonb ->> 'order_id')::uuid;
select private.expire_unpaid_orders();
select is((select status::text from public.orders where id = (tests.v('o12')::jsonb ->> 'order_id')::uuid), 'cancelled', 'unpaid Razorpay orders expire');
update public.store_settings set card_provider = 'stripe';

select * from finish();
rollback;
