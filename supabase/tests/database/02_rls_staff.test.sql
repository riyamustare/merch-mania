-- Staff RBAC: each role can do exactly what its permissions allow; MFA (aal2)
-- and active status are enforced at the database layer.
begin;
\ir _helpers.psql
select no_plan();

select tests.create_user('t-owner@example.com')     as owner     \gset
select tests.create_user('t-admin@example.com')     as admin     \gset
select tests.create_user('t-catalog@example.com')   as catalog   \gset
select tests.create_user('t-orders@example.com')    as orders    \gset
select tests.create_user('t-support@example.com')   as support   \gset
select tests.create_user('t-warehouse@example.com') as warehouse \gset
select tests.create_user('t-analyst@example.com')   as analyst   \gset
select tests.create_user('t-former@example.com')    as former    \gset
select tests.create_user('t-cust@example.com')      as cust      \gset
select tests.make_staff(:'owner', 'Owner');
select tests.make_staff(:'admin', 'Admin');
select tests.make_staff(:'catalog', 'Catalog manager');
select tests.make_staff(:'orders', 'Order manager');
select tests.make_staff(:'support', 'Support agent');
select tests.make_staff(:'warehouse', 'Warehouse');
select tests.make_staff(:'analyst', 'Read-only analyst');
select tests.make_staff(:'former', 'Owner');
select tests.create_order(:'cust') as order_id \gset
insert into public.account_delivery_settings (profile_id) values (:'cust');
insert into public.customer_internal (profile_id) values (:'cust');
select id as pickup_id from public.delivery_methods where code = 'pickup' \gset

-- ---------------------------------------------------------------- JWT claims
select tests.as_postgres();
select ok(
  (public.hook_custom_access_token(jsonb_build_object('user_id', :'support', 'claims', '{}'::jsonb)) -> 'claims' -> 'permissions') ? 'orders.read',
  'hook adds permissions claim for staff');
select is(
  public.hook_custom_access_token(jsonb_build_object('user_id', :'support', 'claims', '{}'::jsonb)) -> 'claims' ->> 'staff_role',
  'Support agent', 'hook adds staff_role claim');
select ok(
  not ((public.hook_custom_access_token(jsonb_build_object('user_id', :'support', 'claims', '{}'::jsonb)) -> 'claims' -> 'permissions') ? 'orders.refund'),
  'support agent token does not carry orders.refund');

-- ---------------------------------------------------------------- MFA is mandatory
select tests.authenticate_as(:'owner', 'aal1');
select is((select count(*)::int from public.orders), 0, 'owner without MFA (aal1) sees no orders');
select is((select count(*)::int from public.audit_log), 0, 'owner without MFA sees no audit log');

-- ---------------------------------------------------------------- Support agent
select tests.authenticate_as(:'support');
select ok((select count(*) from public.orders) > 1, 'support reads all orders');
select ok((select count(*) from public.profiles) > 1, 'support reads customers');
select is((select count(*)::int from public.order_events where order_id = :'order_id'), 2, 'support sees internal order events');
select is((select count(*)::int from public.audit_log), 0, 'support cannot read audit log');
select is((select count(*)::int from public.inventory_levels), 0, 'support cannot read stock levels');
select lives_ok(format($$ update public.customer_internal set notes = 'x' where profile_id = %L $$, :'cust'), 'support can edit customer notes');
update public.account_delivery_settings set allowed_method_ids = array[:'pickup_id'::uuid] where profile_id = :'cust';
update public.store_settings set store_name = 'Hacked by support';
update public.products set title = 'Hacked by support';

-- ---------------------------------------------------------------- Order manager
select tests.authenticate_as(:'orders');
update public.account_delivery_settings set allowed_method_ids = array[:'pickup_id'::uuid], notes = 'pickup only'
 where profile_id = :'cust';
select lives_ok(
  format($$ insert into public.order_events (order_id, type, actor_id) values (%L, 'note.internal', auth.uid()) $$, :'order_id'),
  'order manager can add order notes');
select throws_ok(
  format($$ insert into public.order_events (order_id, type, actor_id) values (%L, 'note.internal', %L) $$, :'order_id', :'support'),
  '42501', null, 'order manager cannot attribute a note to someone else');

-- ---------------------------------------------------------------- Catalog manager
select tests.authenticate_as(:'catalog');
select lives_ok($$ insert into public.products (slug, title) values ('rbac-draft', 'RBAC draft') $$, 'catalog manager creates draft product');
select ok((select count(*) from public.products where status = 'draft') > 0, 'catalog manager sees drafts');
select is((select count(*)::int from public.orders), 0, 'catalog manager cannot read orders');
select is((select count(*)::int from public.profiles), 1, 'catalog manager sees only own profile');
select ok((select count(*) from public.inventory_levels) > 0, 'catalog manager reads stock');

-- ---------------------------------------------------------------- Warehouse
select tests.authenticate_as(:'warehouse');
select ok((select count(*) from public.inventory_levels) > 0, 'warehouse reads stock');
select ok((select count(*) from public.orders) > 0, 'warehouse reads orders');
select throws_ok($$ insert into public.products (slug, title) values ('wh-product', 'nope') $$, '42501', null,
  'warehouse cannot create products');
update public.orders set total_cents = 1 where id = :'order_id';

-- ---------------------------------------------------------------- Analyst (read-only)
select tests.authenticate_as(:'analyst');
select ok((select count(*) from public.orders) > 0, 'analyst reads orders');
update public.orders set total_cents = 2 where id = :'order_id';
update public.profiles set full_name = 'analyst was here' where id = :'cust';
select throws_ok($$ insert into public.discounts (code, title, type) values ('ANALYST', 'x', 'fixed') $$, '42501', null,
  'analyst cannot create discounts');

-- ---------------------------------------------------------------- Admin (no owner-only perms)
select tests.authenticate_as(:'admin');
update public.auth_settings set phone_enabled = false, phone_signup_enabled = false;
select throws_ok(
  format($$ insert into public.staff_members (user_id, role_id) select %L, id from public.staff_roles where name = 'Owner' $$, :'cust'),
  '42501', null, 'admin cannot grant staff roles (staff.manage is owner-only)');
select lives_ok($$ update public.store_settings set store_name = 'Admin store' $$, 'admin edits store settings');

-- ---------------------------------------------------------------- Owner
select tests.authenticate_as(:'owner');
select lives_ok($$ select public.admin_update_auth_settings(true, true, false, true, true, true, true) $$,
  'owner can switch email to grace mode');
select ok((select count(*) from public.audit_log where entity_type = 'auth_settings' and actor_id = auth.uid()) > 0,
  'auth settings change is audit-logged with the actor');
update public.auth_settings set signup_enabled = false; -- no direct UPDATE policy: filtered
select throws_ok($$ select public.admin_update_auth_settings(false, false, false, false, true, true, true, 'DISABLE EMAIL') $$,
  '23514', null, 'owner cannot disable both login methods');

-- ---------------------------------------------------------------- Deactivation is immediate
-- `former` still holds a valid-looking token with Owner permissions...
select tests.as_postgres();
select (public.hook_custom_access_token(jsonb_build_object('user_id', :'former',
          'claims', jsonb_build_object('sub', :'former', 'role', 'authenticated', 'aal', 'aal2'))) -> 'claims') as former_claims \gset
update public.staff_members set is_active = false where user_id = :'former';
select tests.authenticate_with_claims(:'former_claims'::jsonb);
select is((select count(*)::int from public.orders), 0, 'deactivated staff with a still-valid token sees no orders');
select is((select count(*)::int from public.audit_log), 0, 'deactivated staff with a still-valid token sees no audit log');

-- ---------------------------------------------------------------- Verify outcomes as postgres
select tests.as_postgres();
select isnt((select store_name from public.store_settings), 'Hacked by support', 'support could not edit store settings');
select is((select count(*)::int from public.products where title = 'Hacked by support'), 0, 'support could not edit products');
select is((select notes from public.account_delivery_settings where profile_id = :'cust'), 'pickup only',
  'order manager (customers.edit_delivery) restricted the account to pickup');
select is((select total_cents from public.orders where id = :'order_id'), 1000, 'warehouse/analyst could not edit order totals');
select isnt((select full_name from public.profiles where id = :'cust'), 'analyst was here', 'analyst could not edit customers');
select is((select phone_enabled from public.auth_settings), true, 'admin could not change auth settings');
select is((select email_signup_enabled from public.auth_settings), false, 'owner change persisted');
select is((select signup_enabled from public.auth_settings), true, 'direct UPDATE of auth_settings is not possible (RPC only)');

select * from finish();
rollback;
