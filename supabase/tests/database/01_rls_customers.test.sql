-- Customer isolation: a shopper sees only their own data and nothing internal.
begin;
\ir _helpers.psql
select no_plan();

select tests.create_user('rls-a@example.com') as a \gset
select tests.create_user('rls-b@example.com') as b \gset

insert into public.addresses (profile_id, full_name, line1, city, country) values
  (:'a', 'A', '1 A St', 'Oakland', 'US'),
  (:'b', 'B', '1 B St', 'Oakland', 'US');
insert into public.customer_internal (profile_id, notes) values (:'a', 'internal note about A');
insert into public.account_delivery_settings (profile_id, notes) values (:'a', 'gate code 1234');
select tests.create_order(:'a') as order_a \gset
select tests.create_order(:'b') as order_b \gset
insert into public.carts (profile_id) values (:'b');

-- ---------------------------------------------------------------- customer A
select tests.authenticate_as(:'a');

select is((select count(*)::int from public.profiles), 1, 'customer sees only own profile');
select is((select id from public.profiles), :'a'::uuid, 'the visible profile is their own');
select is((select count(*)::int from public.addresses), 1, 'customer sees only own addresses');
select is((select count(*)::int from public.orders), 1, 'customer sees only own orders');
select is((select count(*)::int from public.orders where id = :'order_b'), 0, 'customer cannot read another customer''s order by id');
select is((select count(*)::int from public.order_items where order_id = :'order_b'), 0, 'customer cannot read another customer''s order items');
select is((select count(*)::int from public.order_events where order_id = :'order_a'), 1, 'customer sees only public events of own order');
select is((select count(*)::int from public.order_events where order_id = :'order_b'), 0, 'customer cannot see other customers'' order events');
select is((select count(*)::int from public.carts), 0, 'customer cannot see another customer''s cart');

-- Writes against someone else's rows silently affect nothing (RLS filters them).
update public.addresses set city = 'Hacked' where profile_id = :'b';
delete from public.addresses where profile_id = :'b';
select throws_ok(
  format($$ insert into public.addresses (profile_id, full_name, line1, city, country) values (%L, 'x', 'x', 'x', 'US') $$, :'b'),
  '42501', null, 'customer cannot create an address for another customer');
select throws_ok(
  $$ insert into public.orders (payment_provider, shipping_address, subtotal_cents, total_cents, currency, idempotency_key)
     values ('cod', '{}', 0, 0, 'USD', gen_random_uuid()) $$,
  '42501', null, 'customer cannot insert orders directly (place_order only)');
select is((select count(*)::int from public.orders where id = :'order_a' and status = 'pending'), 1, 'own order still visible');
update public.orders set status = 'completed', total_cents = 0 where id = :'order_a';

-- Own profile: name editable, protected fields not.
select lives_ok($$ update public.profiles set full_name = 'Alice' where id = auth.uid() $$, 'customer can edit own name');
select throws_ok($$ update public.profiles set status = 'active', customer_group_id = null where id = auth.uid() $$,
  '42501', null, 'customer cannot change own group/status');
select throws_ok($$ update public.profiles set email = 'evil@example.com' where id = auth.uid() $$,
  '42501', null, 'customer cannot change verified email directly');

-- Internal / staff-only tables are invisible.
select is((select count(*)::int from public.customer_internal), 0, 'customer cannot read internal notes');
select is((select count(*)::int from public.account_delivery_settings), 0, 'customer cannot read account delivery settings');
select is((select count(*)::int from public.payments), 0, 'customer cannot read payment records');
select is((select count(*)::int from public.audit_log), 0, 'customer cannot read audit log');
select is((select count(*)::int from public.staff_members), 0, 'customer cannot read staff members');
select is((select count(*)::int from public.staff_roles), 0, 'customer cannot read staff roles');
select is((select count(*)::int from public.inventory_levels), 0, 'customer cannot read raw stock levels');
select is((select count(*)::int from public.discounts), 0, 'customer cannot list discount codes');
select is((select count(*)::int from public.customer_groups), 0, 'customer cannot list customer groups');
select is((select count(*)::int from public.webhook_events), 0, 'customer cannot read webhook events');
select is((select count(*)::int from public.products where status <> 'active'), 0, 'customer cannot see draft/archived products');
select ok((select count(*) from public.products) > 0, 'customer can browse active products');
select is((select count(*)::int from public.product_variants v
           where exists (select 1 from public.products p where p.id = v.product_id and p.status <> 'active')), 0,
          'customer cannot see variants of draft products');
-- No matching UPDATE policy: RLS filters the rows (0 updated); verified as postgres below.
update public.store_settings set maintenance_mode = true;
update public.auth_settings set phone_enabled = false;

-- Forged permissions claim without a staff_members row grants nothing.
select tests.authenticate_with_claims(jsonb_build_object(
  'sub', :'a', 'role', 'authenticated', 'aal', 'aal2',
  'staff_role', 'Owner', 'permissions', jsonb_build_array('orders.read', 'customers.read', 'audit.read')));
select is((select count(*)::int from public.orders), 1, 'forged permissions claim does not expose other orders');
select is((select count(*)::int from public.profiles), 1, 'forged permissions claim does not expose other profiles');

-- ---------------------------------------------------------------- verify as postgres
select tests.as_postgres();
select is((select city from public.addresses where profile_id = :'b'), 'Oakland', 'B''s address was not modified by A');
select is((select status::text from public.orders where id = :'order_a'), 'pending', 'customer could not update own order');
select is((select maintenance_mode from public.store_settings), false, 'customer could not enable maintenance mode');
select is((select phone_enabled from public.auth_settings), true, 'customer could not change auth settings');
select is((select full_name from public.profiles where id = :'a'), 'Alice', 'own-name update persisted');

-- ---------------------------------------------------------------- anon
select tests.as_anon();
select ok((select count(*) from public.products) > 0, 'anon can browse active products');
select is((select count(*)::int from public.products where status <> 'active'), 0, 'anon cannot see drafts');
select is((select count(*)::int from public.orders), 0, 'anon sees no orders');
select is((select count(*)::int from public.profiles), 0, 'anon sees no profiles');
select is((select count(*)::int from public.addresses), 0, 'anon sees no addresses');
select ok((select email_enabled or phone_enabled from public.auth_settings), 'anon can read auth settings (login UI)');
select throws_ok($$ insert into public.carts (anonymous_token) values (gen_random_uuid()) $$, '42501', null,
  'anon has no direct write access (guest carts go through RPCs)');

-- ---------------------------------------------------------------- blocked customers
select tests.as_postgres();
update public.profiles set status = 'blocked' where id = :'b';
select ok(
  public.hook_custom_access_token(jsonb_build_object('user_id', :'b', 'claims', '{}'::jsonb)) ? 'error',
  'blocked customer is refused a token (login and refresh)');
select ok(
  not (public.hook_custom_access_token(jsonb_build_object('user_id', :'a', 'claims', '{}'::jsonb)) ? 'error'),
  'active customer gets a token');
select ok(
  not (public.hook_custom_access_token(jsonb_build_object('user_id', :'a', 'claims', '{"permissions":["x.y"],"staff_role":"Owner"}'::jsonb)) -> 'claims' ? 'permissions'),
  'hook strips staff claims from non-staff tokens');

select * from finish();
rollback;
