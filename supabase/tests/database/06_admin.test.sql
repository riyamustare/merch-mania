-- Phase 5: admin core — permissions on every admin RPC, guards, dashboard,
-- order lists, manual orders, status changes, cancel, refunds, address and
-- delivery edits, customers (block, sessions, account delivery), inventory, audit.
begin;
\ir _helpers.psql
select no_plan();

-- ------------------------------------------------------------------ helpers
create table tests.vars (k text primary key, v text not null);
grant select on tests.vars to anon, authenticated;
create or replace function tests.v(p_k text) returns text language sql stable as $$ select v from tests.vars where k = p_k $$;
create or replace function tests.set(p_k text, p_v text) returns void language sql security definer as $$
  insert into tests.vars values (p_k, p_v) on conflict (k) do update set v = excluded.v $$;

create or replace function tests.expire_refund_claim(p_id uuid) returns void language sql security definer as $$
  update private.refund_claims set claimed_until = now() - interval '1 second' where refund_id = p_id $$;
create or replace function tests.staff(p_email text) returns uuid language sql stable security definer as $$
  select id from auth.users where email = p_email $$;
create or replace function tests.as_staff(p_email text) returns void language sql as $$
  select tests.authenticate_as(tests.staff(p_email)) $$;
create or replace function tests.audit(p_action text, p_entity text default null) returns int language sql stable security definer as $$
  select count(*)::int from public.audit_log where action = p_action and (p_entity is null or entity_id = p_entity) $$;
create or replace function tests.tz() returns text language sql stable security definer as $$ select private.store_tz() $$;
create or replace function tests.is_staff(p uuid) returns boolean language sql stable security definer as $$ select private.is_staff_user(p) $$;
create or replace function tests.method(p_code text) returns uuid language sql stable as $$
  select id from public.delivery_methods where code = p_code $$;
create or replace function tests.addr() returns jsonb language sql immutable as $$
  select '{"full_name":"Phone Buyer","line1":"1 Main St","city":"San Francisco","region":"CA","postal_code":"94103","country":"US"}'::jsonb $$;
create or replace function tests.level(p_variant uuid, p_loc text) returns int[] language sql stable security definer as $$
  select array[il.on_hand, il.reserved] from public.inventory_levels il
    join public.inventory_locations l on l.id = il.location_id
   where il.variant_id = p_variant and l.code = p_loc $$;
create or replace function tests.total_level(p_variant uuid) returns int[] language sql stable security definer as $$
  select array[sum(on_hand)::int, sum(reserved)::int] from public.inventory_levels where variant_id = p_variant $$;
create or replace function tests.ord(p_id text) returns public.orders language sql stable security definer as $$
  select * from public.orders where id = p_id::uuid $$;
-- A manual order placed by the given staff member (default owner).
create or replace function tests.manual_order(p_provider text, p_method text default 'standard', p_qty int default 2,
                                              p_customer text default 'customer3@example.com', p_staff text default 'owner@example.com')
returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform tests.as_staff(p_staff);
  r := public.admin_create_order(
    jsonb_build_array(jsonb_build_object('variant_id', tests.v('variant'), 'qty', p_qty)),
    p_provider, tests.method(p_method), gen_random_uuid(),
    p_profile_id => (select id from public.profiles where email = p_customer),
    p_address => tests.addr(),
    p_pickup_location_id => case when p_method = 'pickup'
      then (select id from public.pickup_locations where is_active and (method_id is null or method_id = tests.method('pickup')) order by name limit 1) end);
  perform tests.as_postgres();
  return r;
end $$;
-- Marks a card order paid as the webhook worker would.
create or replace function tests.mark_paid(p_order text) returns void language sql security definer as $$
  update public.payments set status = 'succeeded', provider_ref = 'pi_test_' || replace(p_order, '-', '') where order_id = p_order::uuid;
  update public.orders set payment_status = 'paid', status = 'confirmed' where id = p_order::uuid;
  update public.inventory_reservations set expires_at = 'infinity' where order_id = p_order::uuid $$;

select tests.set('variant', (
  select v.id::text from public.product_variants v join public.products p on p.id = v.product_id
   where p.status = 'active' and v.is_active
     and (select sum(on_hand - reserved) from public.inventory_levels where variant_id = v.id) >= 100
   order by v.sku limit 1));
select tests.set('customer', (select id::text from public.profiles where email = 'customer3@example.com'));

-- ------------------------------------------------------------------ grants
select ok(not has_function_privilege('anon', p.oid, 'execute'), 'anon cannot execute ' || p.proname)
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'admin\_%' order by p.proname;
select ok(has_function_privilege('authenticated', 'public.place_order(uuid, text, uuid, integer, uuid, jsonb, uuid, uuid, uuid, text, jsonb, text)', 'execute')
      and has_function_privilege('anon', 'public.place_order(uuid, text, uuid, integer, uuid, jsonb, uuid, uuid, uuid, text, jsonb, text)', 'execute'),
  'place_order keeps its storefront grants after the refactor');
select ok(not has_function_privilege('authenticated', 'private.place_order_core(uuid, uuid, uuid, text, uuid, text, uuid, integer, uuid, jsonb, uuid, uuid, uuid, text, jsonb, text)', 'execute'),
  'place_order_core is not callable by clients');
select ok(exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'orders'),
  'orders are published to Realtime for the live feed');
select ok(exists (select 1 from cron.job where jobname = 'refresh-dashboard' and schedule = '*/5 * * * *'),
  'dashboard views refresh every 5 minutes');

-- ------------------------------------------------------------------ permissions (RBAC, checked in the database too)
select tests.as_staff('analyst@example.com');
select throws_ok($$ select public.admin_cancel_order(gen_random_uuid()) $$, '42501', 'forbidden', 'analyst cannot cancel');
select throws_ok($$ select public.admin_refund_create(gen_random_uuid(), 100, 'x', gen_random_uuid()) $$, '42501', 'forbidden', 'analyst cannot refund');
select throws_ok($$ select public.admin_refund_claim(gen_random_uuid()) $$, '42501', 'forbidden', 'analyst cannot claim a refund');
select throws_ok($$ select public.admin_adjust_stock(gen_random_uuid(), gen_random_uuid(), 'delta', 1, 'correction', 'x') $$, '42501', 'forbidden', 'analyst cannot adjust stock');
select throws_ok($$ select public.admin_audit_list() $$, '42501', 'forbidden', 'analyst cannot read the audit log');
select lives_ok($$ select public.admin_dashboard() $$, 'analyst reads the dashboard (reports.read)');
select lives_ok($$ select public.admin_orders_list() $$, 'analyst lists orders (orders.read)');

select tests.as_staff('warehouse@example.com');
select throws_ok($$ select public.admin_dashboard() $$, '42501', 'forbidden', 'warehouse has no reports.read');
select throws_ok($$ select public.admin_update_order_status(array[gen_random_uuid()], 'status', 'processing') $$, '42501', 'forbidden',
  'warehouse cannot change order status (orders.edit)');
select lives_ok($$ select public.admin_update_order_status(array[gen_random_uuid()], 'fulfillment_status', 'packed') $$,
  'warehouse can change fulfilment (orders.fulfil)');
select throws_ok($$ select public.admin_customers_list() $$, '42501', 'forbidden', 'warehouse cannot list customers');

select tests.as_staff('support@example.com');
select throws_ok($$ select public.admin_set_customer_status(tests.v('customer')::uuid, 'blocked', 'x') $$, '42501', 'forbidden',
  'support cannot block customers');
select throws_ok($$ select public.admin_apply_account_delivery(jsonb_build_object('profile_ids', jsonb_build_array(tests.v('customer'))), '{"free_shipping":true}') $$,
  '42501', 'forbidden', 'support cannot edit account delivery settings');
select throws_ok($$ update public.profiles set status = 'blocked' where id = tests.v('customer')::uuid $$, '42501', null,
  'customers.edit alone cannot block via a direct update');
select throws_ok($$ select public.admin_create_order('[]', 'cod', gen_random_uuid()) $$, '42501', 'forbidden', 'support cannot create orders');

select tests.as_staff('catalog@example.com');
select throws_ok($$ select public.admin_orders_list() $$, '42501', 'forbidden', 'catalog manager cannot list orders');
select lives_ok($$ select public.admin_products_list() $$, 'catalog manager lists products');

-- Forged claims without an active aal2 staff row are refused.
select tests.authenticate_with_claims(jsonb_build_object('sub', tests.v('customer'), 'role', 'authenticated', 'aal', 'aal2',
  'permissions', jsonb_build_array('orders.read', 'orders.refund')));
select throws_ok($$ select public.admin_orders_list() $$, '42501', 'forbidden', 'forged permission claims are not enough');

select tests.as_staff('owner@example.com');
select tests.authenticate_as(tests.staff('owner@example.com'), 'aal1');
select throws_ok($$ select public.admin_orders_list() $$, '42501', 'forbidden', 'staff without MFA (aal1) are refused');

-- ------------------------------------------------------------------ product publish guard
select tests.as_postgres();
select tests.set('draft', (select id::text from public.products where status = 'draft' limit 1));
select tests.set('active_product', (select id::text from public.products where status = 'active' order by slug limit 1));
-- A role with catalog.write but not catalog.publish.
insert into public.staff_roles (name, description) values ('Copywriter', 'test') ;
insert into public.role_permissions (role_id, permission)
select r.id, p from public.staff_roles r, unnest(array['catalog.read', 'catalog.write']) p where r.name = 'Copywriter';
select tests.set('copywriter', tests.create_user('copy@example.com')::text);
select tests.make_staff(tests.v('copywriter')::uuid, 'Copywriter');
select tests.authenticate_as(tests.v('copywriter')::uuid);
select lives_ok($$ update public.products set seo_title = 'New title' where id = tests.v('active_product')::uuid $$,
  'catalog.write edits product fields');
select throws_ok($$ update public.products set status = 'archived' where id = tests.v('active_product')::uuid $$, '42501', null,
  'catalog.write alone cannot change status');
select throws_ok($$ update public.products set publish_at = now() + interval '1 day' where id = tests.v('active_product')::uuid $$, '42501', null,
  'catalog.write alone cannot schedule publishing');
select tests.as_staff('catalog@example.com');
select lives_ok($$ update public.products set status = 'archived' where id = tests.v('active_product')::uuid $$,
  'catalog.publish changes status');

-- ------------------------------------------------------------------ dashboard
-- Views are refreshed by pg_cron every 5 minutes; refresh now so the check
-- doesn't depend on what ran (e.g. e2e orders) since the last refresh.
select tests.as_postgres();
select private.refresh_dashboard();
select tests.as_staff('owner@example.com');
select ok((public.admin_dashboard() ->> 'refreshed_at') is not null, 'dashboard comes from the refreshed views');
select is(jsonb_array_length(public.admin_dashboard() -> 'last_30_days'), 30, 'dashboard has 30 days of sales');
select ok((public.admin_dashboard() -> 'today' ->> 'orders')::int
          = (select count(*) from public.orders
              where status <> 'cancelled' and (placed_at at time zone tests.tz())::date = (now() at time zone tests.tz())::date),
  'today''s orders match the orders table after a refresh');

-- ------------------------------------------------------------------ order list (keyset)
select is(jsonb_array_length(public.admin_orders_list('{}', null, 25) -> 'rows'), 25, 'order list returns a page');
select ok((public.admin_orders_list('{}', null, 25) ->> 'has_more')::boolean, 'order list reports more pages');
select is(
  (select count(*)::int from (
     select jsonb_array_elements(public.admin_orders_list('{}', null, 25) -> 'rows') ->> 'id'
     intersect
     select jsonb_array_elements(public.admin_orders_list('{}', public.admin_orders_list('{}', null, 25) -> 'next_cursor', 25) -> 'rows') ->> 'id') x),
  0, 'page 2 does not repeat page 1');
select ok((select bool_and(r ->> 'status' = 'processing') from jsonb_array_elements(public.admin_orders_list('{"status":"processing"}') -> 'rows') r),
  'status filter');
select ok((select bool_and(r ->> 'payment_provider' = 'cod' and r ->> 'payment_status' = 'pending')
             from jsonb_array_elements(public.admin_orders_list('{"payment_provider":"cod","payment_status":"pending"}') -> 'rows') r),
  'combined payment filters');
select is((public.admin_orders_list(jsonb_build_object('q', 'ORD-' || (select min(order_number) from public.orders))) -> 'rows' -> 0 ->> 'order_number')::bigint,
  (select min(order_number) from public.orders), 'search by order number with prefix');
select ok((select bool_and(r ->> 'profile_id' = tests.v('customer'))
             from jsonb_array_elements(public.admin_orders_list(jsonb_build_object('profile_id', tests.v('customer'))) -> 'rows') r),
  'customer filter');
select ok((select bool_and((r ->> 'placed_at')::timestamptz >= ('2026-11-01'::timestamp at time zone tests.tz())
                       and (r ->> 'placed_at')::timestamptz < ('2026-11-02'::timestamp at time zone tests.tz()))
             from jsonb_array_elements(public.admin_orders_list('{"from":"2026-11-01","to":"2026-11-01"}', null, 200) -> 'rows') r),
  'date filter uses the store timezone');
select is(jsonb_array_length(public.admin_orders_list('{"q":"ab"}') -> 'rows'), 0, 'too-short name search returns nothing');

-- ------------------------------------------------------------------ manual (phone) orders
select tests.set('before', array_to_string(tests.total_level(tests.v('variant')::uuid), ','));
select tests.set('cod_order', (tests.manual_order('cod')) ->> 'order_id');
select is((tests.ord(tests.v('cod_order'))).status, 'confirmed', 'manual COD order is confirmed');
select is((tests.ord(tests.v('cod_order'))).profile_id, tests.v('customer')::uuid, 'manual order belongs to the customer');
select is((select actor_id from public.order_events where order_id = tests.v('cod_order')::uuid and type = 'order.placed'),
  tests.staff('owner@example.com'), 'order.placed records the staff member');
select is((select payload ->> 'channel' from public.order_events where order_id = tests.v('cod_order')::uuid and type = 'order.placed'),
  'admin', 'order.placed records the admin channel');
select is((tests.total_level(tests.v('variant')::uuid))[2], split_part(tests.v('before'), ',', 2)::int + 2, 'manual order reserves stock');
select is((select count(*)::int from public.carts c where not exists (select 1 from public.cart_items ci where ci.cart_id = c.id)
            and c.profile_id is null and c.created_at = now()), 0, 'temporary cart is removed');
select ok(exists (select 1 from public.audit_log where action = 'order.create_manual' and entity_id = tests.v('cod_order')),
  'manual order is audit-logged');

select tests.as_staff('owner@example.com');
select throws_ok($$ select public.admin_create_order(jsonb_build_array(jsonb_build_object('variant_id', tests.v('variant'), 'qty', 1)),
  'cod', tests.method('standard'), gen_random_uuid(), p_profile_id => tests.staff('admin@example.com'), p_address => tests.addr()) $$,
  'P0001', 'customer_not_found', 'manual orders cannot be placed for staff accounts');
select throws_ok($$ select public.admin_create_order(jsonb_build_array(jsonb_build_object('variant_id', tests.v('variant'), 'qty', 1)),
  'cod', tests.method('standard'), gen_random_uuid(), p_profile_id => tests.v('customer')::uuid, p_address => tests.addr(),
  p_expected_total_cents => 1) $$,
  'P0001', 'price_changed', 'manual orders check the previewed total');

-- Idempotent: the same key from the same staff member replays.
select tests.set('key', gen_random_uuid()::text);
select tests.set('replay1', public.admin_create_order(jsonb_build_array(jsonb_build_object('variant_id', tests.v('variant'), 'qty', 1)),
  'cod', tests.method('standard'), tests.v('key')::uuid, p_contact => '{"email":"walkin@example.com"}', p_address => tests.addr()) ->> 'order_id');
select ok((public.admin_create_order(jsonb_build_array(jsonb_build_object('variant_id', tests.v('variant'), 'qty', 1)),
  'cod', tests.method('standard'), tests.v('key')::uuid, p_contact => '{"email":"walkin@example.com"}', p_address => tests.addr()) ->> 'replayed')::boolean,
  'manual order replays on the same idempotency key');
select is((tests.ord(tests.v('replay1'))).profile_id, null, 'guest phone order has no profile');

-- Account delivery restrictions apply to manual orders too.
select tests.as_staff('orders@example.com');
select lives_ok($$ select public.admin_apply_account_delivery(jsonb_build_object('profile_ids', jsonb_build_array(tests.v('customer'))),
  jsonb_build_object('allowed_method_ids', jsonb_build_array(tests.method('pickup')), 'default_method_id', tests.method('pickup'))) $$,
  'order manager restricts a customer to pickup');
select tests.as_staff('owner@example.com');
select throws_ok($$ select public.admin_create_order(jsonb_build_array(jsonb_build_object('variant_id', tests.v('variant'), 'qty', 1)),
  'cod', tests.method('standard'), gen_random_uuid(), p_profile_id => tests.v('customer')::uuid, p_address => tests.addr()) $$,
  'P0001', 'delivery_unavailable', 'a pickup-only customer cannot get standard delivery, even by phone');
select is((select array_agg(m ->> 'code') from jsonb_array_elements(public.admin_create_order(
  jsonb_build_array(jsonb_build_object('variant_id', tests.v('variant'), 'qty', 1)), 'cod', tests.method('pickup'),
  p_profile_id => tests.v('customer')::uuid, p_address => tests.addr(), p_quote_only => true) -> 'delivery_methods') m),
  array['pickup'], 'quote offers only pickup to that customer');
select lives_ok($$ select public.admin_apply_account_delivery(jsonb_build_object('profile_ids', jsonb_build_array(tests.v('customer'))), null) $$,
  'removing account delivery settings');
select is((select count(*)::int from public.account_delivery_settings where profile_id = tests.v('customer')::uuid), 0, 'settings removed');
select throws_ok($$ select public.admin_apply_account_delivery(jsonb_build_object('profile_ids', jsonb_build_array(tests.v('customer'))),
  jsonb_build_object('allowed_method_ids', jsonb_build_array(tests.method('pickup')), 'default_method_id', tests.method('standard'))) $$,
  'P0001', 'invalid_request', 'default method must be one of the allowed methods');

-- Bulk by tag.
select tests.as_postgres();
insert into public.customer_internal (profile_id, tags)
select id, array['wholesale'] from public.profiles where email in ('customer4@example.com', 'customer5@example.com')
on conflict (profile_id) do update set tags = excluded.tags;
select tests.as_staff('owner@example.com');
select is((public.admin_apply_account_delivery('{"tag":"wholesale"}', '{"free_shipping":true,"cod_allowed":false}') ->> 'count')::int, 2,
  'bulk-apply delivery settings by tag');
select is((select count(*)::int from public.account_delivery_settings a join public.profiles p on p.id = a.profile_id
            where p.email in ('customer4@example.com', 'customer5@example.com') and a.free_shipping and a.cod_allowed = false), 2,
  'both tagged customers got the settings');
select ok(exists (select 1 from public.audit_log where action = 'customer.bulk_delivery'), 'bulk apply is audit-logged');

-- ------------------------------------------------------------------ status changes
select tests.as_staff('warehouse@example.com');
select is(jsonb_array_length(public.admin_update_order_status(array[tests.v('cod_order')::uuid], 'fulfillment_status', 'shipped') -> 'skipped'), 1,
  'cannot ship an unpacked order');
select is(public.admin_update_order_status(array[tests.v('cod_order')::uuid], 'fulfillment_status', 'ready_for_pickup') -> 'skipped' -> 0 ->> 'reason',
  'invalid_transition', 'skipped orders report why');
select is(jsonb_array_length(public.admin_update_order_status(array[tests.v('cod_order')::uuid], 'fulfillment_status', 'packed') -> 'updated'), 1,
  'pack');
select is((tests.ord(tests.v('cod_order'))).status, 'processing', 'packing moves the order to processing');
select is(public.admin_update_order_status(array[tests.v('cod_order')::uuid], 'fulfillment_status', 'ready_for_pickup') -> 'skipped' -> 0 ->> 'reason',
  'not_pickup', 'a delivery order cannot be ready for pickup');
select tests.set('before', array_to_string(tests.total_level(tests.v('variant')::uuid), ','));
select is(jsonb_array_length(public.admin_update_order_status(array[tests.v('cod_order')::uuid], 'fulfillment_status', 'shipped') -> 'updated'), 1,
  'ship');
select is(tests.total_level(tests.v('variant')::uuid),
  array[split_part(tests.v('before'), ',', 1)::int - 2, split_part(tests.v('before'), ',', 2)::int - 2],
  'shipping consumes the reservation (on hand and reserved both drop)');
select is((select count(*)::int from public.inventory_reservations where order_id = tests.v('cod_order')::uuid), 0, 'reservation rows are gone');
select lives_ok($$ select public.admin_update_order_status(array[tests.v('cod_order')::uuid], 'fulfillment_status', 'delivered') $$, 'deliver');
select is(array[(tests.ord(tests.v('cod_order'))).status::text, (tests.ord(tests.v('cod_order'))).payment_status::text], array['completed', 'paid'],
  'COD delivered: order completed and paid');
select is((select status::text from public.payments where order_id = tests.v('cod_order')::uuid), 'succeeded', 'COD payment row succeeded');
select ok(exists (select 1 from public.order_events where order_id = tests.v('cod_order')::uuid and type = 'order.fulfillment_changed' and is_public),
  'fulfilment changes are on the customer timeline');
select ok(tests.audit('order.fulfillment_status', tests.v('cod_order')) >= 3,
  'status changes are audit-logged');

-- Bulk status with a mix of valid and invalid orders.
select tests.as_postgres();
select tests.set('p1', (select id::text from public.orders where status = 'confirmed' and fulfillment_status = 'unfulfilled' order by id limit 1));
select tests.set('p2', (select id::text from public.orders where status = 'completed' order by id limit 1));
select tests.as_staff('orders@example.com');
select tests.set('bulk', public.admin_update_order_status(array[tests.v('p1')::uuid, tests.v('p2')::uuid, gen_random_uuid()], 'status', 'processing')::text);
select is(tests.v('bulk')::jsonb -> 'updated', jsonb_build_array(tests.v('p1')), 'bulk update applies the valid move');
select is((select array_agg(x ->> 'reason' order by x ->> 'reason') from jsonb_array_elements(tests.v('bulk')::jsonb -> 'skipped') x),
  array['invalid_transition', 'not_found'], 'and skips the rest with reasons');
select throws_ok($$ select public.admin_update_order_status(array(select gen_random_uuid() from generate_series(1, 501)), 'status', 'processing') $$,
  'P0001', 'too_many', 'bulk updates over 500 go to the job queue');
select throws_ok($$ select public.admin_update_order_status(array[tests.v('p1')::uuid], 'status', 'cancelled') $$,
  'P0001', 'invalid_request', 'cancelling is not a plain status change');

-- ------------------------------------------------------------------ cancel
select tests.set('card_order', (tests.manual_order('stripe', 'standard', 3)) ->> 'order_id');
select tests.set('before', array_to_string(tests.total_level(tests.v('variant')::uuid), ','));
select tests.as_staff('support@example.com');
select throws_ok($$ select public.admin_cancel_order(tests.v('card_order')::uuid) $$, '42501', 'forbidden', 'support cannot cancel');
select tests.as_staff('orders@example.com');
select is((public.admin_cancel_order(tests.v('card_order')::uuid, 'Customer called') ->> 'refundable_cents')::int, 0,
  'cancelling an unpaid order: nothing to refund');
select is((tests.ord(tests.v('card_order'))).status, 'cancelled', 'order cancelled');
select is((tests.total_level(tests.v('variant')::uuid))[2], split_part(tests.v('before'), ',', 2)::int - 3, 'cancel releases the reserved stock');
select throws_ok($$ select public.admin_cancel_order(tests.v('cod_order')::uuid) $$, 'P0001', 'not_cancellable', 'delivered orders cannot be cancelled');

-- ------------------------------------------------------------------ refunds
-- COD (manual): succeeds immediately.
select tests.as_staff('orders@example.com');
select tests.set('cod_item', (select id::text from public.order_items where order_id = tests.v('cod_order')::uuid limit 1));
select tests.set('before', array_to_string(tests.total_level(tests.v('variant')::uuid), ','));
select is(public.admin_refund_create(tests.v('cod_order')::uuid, 1000, 'Damaged', gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('order_item_id', tests.v('cod_item'), 'qty', 1)), true) -> 'refund' ->> 'status',
  'succeeded', 'cash refund is recorded as succeeded');
select is((tests.ord(tests.v('cod_order'))).payment_status::text, 'partially_refunded', 'order partially refunded');
select is((tests.ord(tests.v('cod_order'))).refunded_cents, 1000, 'refunded amount recorded');
select is((tests.total_level(tests.v('variant')::uuid))[1], split_part(tests.v('before'), ',', 1)::int + 1, 'shipped item restocked');
select ok(exists (select 1 from public.inventory_adjustments where variant_id = tests.v('variant')::uuid and reason_code = 'returned'
                    and actor_id = tests.staff('orders@example.com')), 'restock is an inventory adjustment by the staff member');
select throws_ok($$ select public.admin_refund_create(tests.v('cod_order')::uuid, 1, 'x', gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('order_item_id', tests.v('cod_item'), 'qty', 2))) $$,
  'P0001', 'invalid_items', 'cannot refund more items than remain');
select throws_ok($$ select public.admin_refund_create(tests.v('cod_order')::uuid, (tests.ord(tests.v('cod_order'))).total_cents, 'x', gen_random_uuid()) $$,
  'P0001', 'invalid_amount', 'cannot refund more than was paid');
select throws_ok($$ select public.admin_refund_create(tests.v('cod_order')::uuid, 100, '  ', gen_random_uuid()) $$,
  'P0001', 'reason_required', 'a refund needs a reason');
select lives_ok($$ select public.admin_refund_create(tests.v('cod_order')::uuid,
    (tests.ord(tests.v('cod_order'))).total_cents - (tests.ord(tests.v('cod_order'))).refunded_cents, 'Rest', gen_random_uuid()) $$,
  'refund the remainder');
select is((tests.ord(tests.v('cod_order'))).payment_status::text, 'refunded', 'fully refunded');
select throws_ok($$ select public.admin_refund_create(tests.v('card_order')::uuid, 100, 'x', gen_random_uuid()) $$,
  'P0001', 'not_refundable', 'unpaid orders cannot be refunded');

-- Card: pending until the provider answers; idempotent; failure rolls back.
select tests.set('card2', (tests.manual_order('stripe', 'standard', 2)) ->> 'order_id');
select tests.mark_paid(tests.v('card2'));
select tests.set('card2_item', (select id::text from public.order_items where order_id = tests.v('card2')::uuid limit 1));
select tests.set('rkey', gen_random_uuid()::text);
select tests.as_staff('orders@example.com');
select tests.set('refund', public.admin_refund_create(tests.v('card2')::uuid, 500, 'Late', tests.v('rkey')::uuid,
  jsonb_build_array(jsonb_build_object('order_item_id', tests.v('card2_item'), 'qty', 1))) -> 'refund' ->> 'id');
select is((select status::text from public.refunds where id = tests.v('refund')::uuid), 'pending', 'card refund waits for the provider');
select is(public.admin_refund_create(tests.v('card2')::uuid, 500, 'Late', tests.v('rkey')::uuid) -> 'refund' ->> 'id', tests.v('refund'),
  'double submit replays the same refund');
select is(public.admin_refund_create(tests.v('card2')::uuid, 500, 'Late', tests.v('rkey')::uuid) ->> 'provider_ref',
  'pi_test_' || replace(tests.v('card2'), '-', ''), 'the payment intent is returned for the provider call');
select is((tests.ord(tests.v('card2'))).refunded_cents, 500, 'amount is reserved while pending');
select lives_ok($$ select public.admin_refund_finalize(tests.v('refund')::uuid, 'failed', 're_failed') $$, 'provider declined');
select is((tests.ord(tests.v('card2'))).refunded_cents, 0, 'failed refund gives the amount back');
select is((select refunded_qty from public.order_items where id = tests.v('card2_item')::uuid), 0, 'and the item quantity');
select is((tests.ord(tests.v('card2'))).payment_status::text, 'paid', 'payment status unchanged');

select tests.set('before', array_to_string(tests.total_level(tests.v('variant')::uuid), ','));
select tests.set('refund', public.admin_refund_create(tests.v('card2')::uuid, 700, 'Late', gen_random_uuid(),
  jsonb_build_array(jsonb_build_object('order_item_id', tests.v('card2_item'), 'qty', 1))) -> 'refund' ->> 'id');
-- One gateway call at a time: the server claims the refund before calling the provider.
select is(public.admin_refund_claim(tests.v('refund')::uuid), true, 'first caller claims the pending refund');
select is(public.admin_refund_claim(tests.v('refund')::uuid), false, 'a concurrent caller is refused while it is claimed');
select is(public.admin_refund_claim(tests.v('refund')::uuid, true), true, 'the claim is released after a provider error');
select is(public.admin_refund_claim(tests.v('refund')::uuid), true, 'and can be claimed again');
select tests.expire_refund_claim(tests.v('refund')::uuid);
select is(public.admin_refund_claim(tests.v('refund')::uuid), true, 'a lapsed claim (server died mid-call) can be taken over');
select is(public.admin_refund_claim(gen_random_uuid()), false, 'an unknown refund cannot be claimed');
select is(public.admin_refund_finalize(tests.v('refund')::uuid, 'succeeded', 're_123') ->> 'status', 'succeeded', 'provider confirmed');
select tests.expire_refund_claim(tests.v('refund')::uuid);
select is(public.admin_refund_claim(tests.v('refund')::uuid), false, 'a settled refund cannot be claimed');
select is(public.admin_refund_finalize(tests.v('refund')::uuid, 'failed', null) ->> 'status', 'succeeded', 'finalize is idempotent');
select is((tests.ord(tests.v('card2'))).payment_status::text, 'partially_refunded', 'card order partially refunded');
select is((select status::text from public.payments where order_id = tests.v('card2')::uuid), 'partially_refunded', 'payment row too');
select is(tests.total_level(tests.v('variant')::uuid),
  array[split_part(tests.v('before'), ',', 1)::int, split_part(tests.v('before'), ',', 2)::int - 1],
  'unshipped refunded item releases its reservation (no restock needed)');
select ok(exists (select 1 from public.order_events where order_id = tests.v('card2')::uuid and type = 'refund.succeeded' and is_public),
  'refund is on the customer timeline');
select ok((select count(*) from public.refunds where order_id = tests.v('card2')::uuid) = 2
          and tests.audit('update', tests.v('refund')) + tests.audit('insert', tests.v('refund')) >= 1, 'refunds are audit-logged');

-- ------------------------------------------------------------------ address / delivery edits
select tests.as_staff('support@example.com');
select is(public.admin_update_order_address(tests.v('card2')::uuid, 'shipping',
  tests.addr() || '{"line1":"9 New St"}') ->> 'line1', '9 New St', 'support edits the shipping address before fulfilment');
select throws_ok($$ select public.admin_update_order_address(tests.v('card2')::uuid, 'shipping', '{"line1":"x"}') $$,
  'P0001', 'invalid_address', 'incomplete address refused');
select throws_ok($$ select public.admin_update_order_address(tests.v('cod_order')::uuid, 'shipping', tests.addr()) $$,
  'P0001', 'not_editable', 'fulfilled orders cannot be edited');
select is(public.admin_update_order_delivery(tests.v('card2')::uuid, tests.method('pickup'),
  p_pickup_location_id => (select id from public.pickup_locations where is_active and (method_id is null or method_id = tests.method('pickup')) order by name limit 1)) ->> 'type',
  'pickup', 'switch an order to pickup');
select is((tests.ord(tests.v('card2'))).shipping_address ->> 'full_name', 'Phone Buyer', 'pickup address keeps the customer name');
select ok((tests.ord(tests.v('card2'))).shipping_address ? 'pickup_location', 'shipping address is the pickup point');
select is(public.admin_update_order_delivery(tests.v('card2')::uuid, tests.method('standard')) ->> 'type', 'standard', 'and back to delivery');
select is((tests.ord(tests.v('card2'))).shipping_address ->> 'line1', '1 Main St', 'back to delivery restores the customer address');
select throws_ok($$ select public.admin_update_order_delivery(tests.v('card2')::uuid, tests.method('scheduled')) $$,
  'P0001', 'slot_unavailable', 'scheduled delivery needs a slot');

select tests.as_staff('owner@example.com');
select ok(jsonb_array_length(public.admin_order_detail(tests.v('card2')::uuid) -> 'events') >= 5, 'order detail has the full timeline');
select ok(not (public.admin_order_detail(tests.v('card2')::uuid) -> 'order' ? 'access_token'), 'detail hides the order access token');
select is(jsonb_array_length(public.admin_order_detail(tests.v('card2')::uuid) -> 'refunds'), 2, 'detail lists refunds');
select lives_ok($$ select public.admin_add_order_note(tests.v('card2')::uuid, 'Called customer') $$, 'add internal note');
select ok(exists (select 1 from public.order_events where order_id = tests.v('card2')::uuid and type = 'note.added' and not is_public
                    and actor_id = tests.staff('owner@example.com')), 'notes are internal events');

-- ------------------------------------------------------------------ customers
select tests.as_staff('owner@example.com');
select ok((select bool_and(not tests.is_staff((r ->> 'id')::uuid))
             from jsonb_array_elements(public.admin_customers_list('{}', null, 200) -> 'rows') r), 'customer list excludes staff');
select is((public.admin_customers_list('{"q":"customer3@"}') -> 'rows' -> 0 ->> 'email'), 'customer3@example.com', 'search customers by email');
select ok((public.admin_customers_list('{"tag":"wholesale"}') -> 'rows' -> 0 -> 'tags') ? 'wholesale', 'filter customers by tag');
select is((public.admin_customer_detail(tests.v('customer')::uuid) -> 'stats' ->> 'orders_count')::int,
  (select count(*)::int from public.orders where profile_id = tests.v('customer')::uuid and status <> 'cancelled'), 'customer order count');

-- Block: needs a reason, revokes sessions, blocks checkout; unblock restores.
select tests.as_postgres();
insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (gen_random_uuid(), tests.v('customer')::uuid, now(), now(), 'aal1');
select tests.as_staff('admin@example.com');
select throws_ok($$ select public.admin_set_customer_status(tests.v('customer')::uuid, 'blocked') $$, 'P0001', 'reason_required', 'blocking needs a reason');
select throws_ok($$ select public.admin_set_customer_status(tests.staff('orders@example.com'), 'blocked', 'x') $$, 'P0001', 'staff_account',
  'staff accounts cannot be blocked here');
select is((public.admin_set_customer_status(tests.v('customer')::uuid, 'blocked', 'Chargebacks') ->> 'sessions_revoked')::int, 1,
  'blocking revokes sessions');
select is((select status::text from public.profiles where id = tests.v('customer')::uuid), 'blocked', 'customer blocked');
select ok(exists (select 1 from public.audit_log where action = 'customer.block' and entity_id = tests.v('customer')), 'block is audit-logged');
select tests.as_postgres();
select is(public.hook_custom_access_token(jsonb_build_object('user_id', tests.v('customer'), 'claims', '{}'::jsonb)) -> 'error' ->> 'http_code',
  '403', 'a blocked customer cannot get a token');
select tests.as_staff('owner@example.com');
select throws_ok($$ select public.admin_create_order(jsonb_build_array(jsonb_build_object('variant_id', tests.v('variant'), 'qty', 1)),
  'cod', tests.method('standard'), gen_random_uuid(), p_profile_id => tests.v('customer')::uuid, p_address => tests.addr()) $$,
  'P0001', 'customer_blocked', 'blocked customers cannot order');
select tests.as_staff('admin@example.com');
select is(public.admin_set_customer_status(tests.v('customer')::uuid, 'active') ->> 'status', 'active', 'unblock');
select is((public.admin_force_logout(tests.v('customer')::uuid) ->> 'sessions_revoked')::int, 0, 'force logout with no sessions');

-- ------------------------------------------------------------------ inventory
-- Earlier steps may have consumed every reservation of this variant at MAIN:
-- hold one unit so the "below reserved" guard has something to protect.
select tests.as_postgres();
update public.inventory_levels il set on_hand = greatest(il.on_hand, 1), reserved = greatest(il.reserved, 1)
  from public.inventory_locations l
 where l.id = il.location_id and l.code = 'MAIN' and il.variant_id = tests.v('variant')::uuid;
select tests.as_staff('warehouse@example.com');
select tests.set('main', (select id::text from public.inventory_locations where code = 'MAIN'));
select tests.set('before', array_to_string(tests.level(tests.v('variant')::uuid, 'MAIN'), ','));
select is((public.admin_adjust_stock(tests.v('variant')::uuid, tests.v('main')::uuid, 'delta', 10, 'received', 'PO 123') ->> 'on_hand')::int,
  split_part(tests.v('before'), ',', 1)::int + 10, 'receive stock');
select is((public.admin_adjust_stock(tests.v('variant')::uuid, tests.v('main')::uuid, 'set', split_part(tests.v('before'), ',', 1)::int, 'correction', 'Count') ->> 'delta')::int,
  -10, 'stock count sets on hand and records the difference');
select throws_ok($$ select public.admin_adjust_stock(tests.v('variant')::uuid, tests.v('main')::uuid, 'set',
    greatest((tests.level(tests.v('variant')::uuid, 'MAIN'))[2] - 1, 0), 'lost', 'x') $$,
  'P0001', null, 'cannot go below what is reserved for orders');
select throws_ok($$ select public.admin_adjust_stock(tests.v('variant')::uuid, tests.v('main')::uuid, 'delta', 1, 'correction', '') $$,
  'P0001', 'reason_required', 'adjustments need a reason');
select is((select count(*)::int from public.inventory_adjustments where variant_id = tests.v('variant')::uuid
            and actor_id = tests.staff('warehouse@example.com')), 2, 'each adjustment is recorded with its author');
select is(tests.audit('inventory.adjust', tests.v('variant') || ':' || tests.v('main')), 2, 'and audit-logged');
select ok(jsonb_array_length(public.admin_variant_stock(tests.v('variant')::uuid) -> 'adjustments') >= 2, 'stock history');
select ok(jsonb_array_length(public.admin_variant_stock(tests.v('variant')::uuid) -> 'levels') = 2, 'levels for every location');
select ok((select bool_and((r ->> 'available')::int <= 0) from jsonb_array_elements(public.admin_inventory_list('{"stock":"out"}') -> 'rows') r),
  'out-of-stock filter');
select is(public.admin_inventory_list(jsonb_build_object('q', (select sku from public.product_variants where id = tests.v('variant')::uuid))) -> 'rows' -> 0 ->> 'variant_id',
  tests.v('variant'), 'search inventory by SKU');

-- ------------------------------------------------------------------ audit viewer
select tests.as_staff('owner@example.com');
select ok((select bool_and(r ->> 'actor_email' = 'warehouse@example.com')
             from jsonb_array_elements(public.admin_audit_list(jsonb_build_object('actor_id', tests.staff('warehouse@example.com'))) -> 'rows') r),
  'audit log filtered by actor');
select ok((select bool_and(r ->> 'action' = 'inventory.adjust')
             from jsonb_array_elements(public.admin_audit_list('{"action":"inventory.adjust"}') -> 'rows') r)
          and jsonb_array_length(public.admin_audit_list('{"action":"inventory.adjust"}') -> 'rows') = 2, 'audit log filtered by action');
select ok((public.admin_audit_list('{"action":"inventory.adjust"}') -> 'rows' -> 0) ?& array['before', 'after'], 'audit rows carry before/after');
select ok(jsonb_array_length(public.admin_staff_options()) >= 7, 'staff options for filters');

-- ------------------------------------------------------------------ product image objects
select tests.as_postgres();
insert into storage.objects (bucket_id, name) values ('product-images', 'tests/pgtap.png');
select tests.as_staff('catalog@example.com');
select ok(exists (select 1 from storage.objects where bucket_id = 'product-images' and name = 'tests/pgtap.png'),
  'catalog staff can list product image objects');
select tests.as_postgres();
select tests.authenticate_as((select id from public.profiles where email = 'customer3@example.com'));
select ok(not exists (select 1 from storage.objects where bucket_id = 'product-images'),
  'customers cannot list storage objects (public delivery only)');

-- ------------------------------------------------------------------ payment gateway switch (Owner-only)
select tests.as_staff('admin@example.com');
select throws_ok($$ select public.admin_update_payment_settings(true, 'razorpay', true) $$, '42501', null,
  'Admins cannot switch the payment gateway');
select throws_ok($$ update public.store_settings set card_provider = 'razorpay' $$, '42501', null,
  'nor change it by editing store settings directly');
select lives_ok($$ update public.store_settings set low_stock_threshold = low_stock_threshold $$, 'other store settings stay editable');
select tests.as_staff('owner@example.com');
select is(public.admin_update_payment_settings(true, 'razorpay', true), '{"card_enabled": true, "card_provider": "razorpay", "cod_enabled": true}'::jsonb,
  'the Owner switches to Razorpay');
select throws_ok($$ select public.admin_update_payment_settings(true, 'paypal', true) $$, 'P0001', 'invalid_request', 'unknown gateways are refused');
select is(public.admin_update_payment_settings(true, 'stripe', true) ->> 'card_provider', 'stripe', 'and back to Stripe');
select tests.as_postgres();

select * from finish();
rollback;
