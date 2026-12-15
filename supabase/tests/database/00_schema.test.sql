-- Structural guarantees that must hold for every future migration too.
begin;
\ir _helpers.psql
select no_plan();

-- Every table in public (incl. partitions) has RLS enabled.
select is(
  array(select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity order by 1),
  '{}'::text[],
  'every public table has RLS enabled');

-- Every non-partition public table has at least one policy (RLS on + no policy
-- is deny-all, which is almost always a mistake).
select is(
  array(select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
          and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)
        order by 1),
  '{}'::text[],
  'every public table has at least one policy');

-- Every foreign key is covered by an index whose leading columns are the FK columns.
select is(
  array(
    select format('%s(%s)', con.conrelid::regclass, array_to_string(array(
             select a.attname from unnest(con.conkey) k join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k), ','))
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where con.contype = 'f' and n.nspname = 'public' and not c.relispartition
      and not exists (
        select 1 from pg_index i
        where i.indrelid = con.conrelid
          and (i.indkey::int2[])[0:cardinality(con.conkey) - 1] @> con.conkey
          and (i.indkey::int2[])[0:cardinality(con.conkey) - 1] <@ con.conkey)
    order by 1),
  '{}'::text[],
  'every foreign key has a covering index');

-- security definer functions must pin search_path (prevents search_path hijacking).
select is(
  array(select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'private') and p.prosecdef
          and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%')
        order by 1),
  '{}'::text[],
  'every security definer function sets search_path');

-- Auth hooks are callable by Supabase Auth only, never via the Data API.
select ok(not has_function_privilege('anon', 'public.hook_custom_access_token(jsonb)', 'execute'), 'anon cannot call access token hook');
select ok(not has_function_privilege('authenticated', 'public.hook_custom_access_token(jsonb)', 'execute'), 'authenticated cannot call access token hook');
select ok(not has_function_privilege('authenticated', 'public.hook_before_user_created(jsonb)', 'execute'), 'authenticated cannot call before-user-created hook');
select ok(has_function_privilege('supabase_auth_admin', 'public.hook_custom_access_token(jsonb)', 'execute'), 'auth admin can call access token hook');

-- Grants hardening.
select ok(not has_table_privilege('anon', 'public.orders', 'insert'), 'anon has no INSERT grant on orders');
select ok(not has_table_privilege('authenticated', 'public.orders', 'truncate'), 'authenticated has no TRUNCATE grant');
select ok(not has_table_privilege('service_role', 'public.audit_log', 'update'), 'audit_log is not updatable even by service_role');

-- Singleton settings + at-least-one-login-method constraint.
select throws_ok(
  $$ update public.auth_settings set email_enabled = false, email_signup_enabled = false,
                                     phone_enabled = false, phone_signup_enabled = false $$,
  '23514', null, 'cannot disable both email and phone login');
select throws_ok($$ insert into public.store_settings (id) values (false) $$, '23514', null, 'store_settings is a singleton');

-- audit_log is append-only.
select throws_ok($$ delete from public.audit_log $$, '42501', 'audit_log is append-only', 'audit_log rows cannot be deleted');

-- Partitions exist for the current month.
select ok(to_regclass('private.order_events_' || to_char(now(), 'YYYYMM')) is not null, 'order_events partition for current month exists');
select ok(to_regclass('private.audit_log_' || to_char(now(), 'YYYYMM')) is not null, 'audit_log partition for current month exists');
select ok(exists (select 1 from cron.job where jobname = 'maintain-partitions'), 'partition maintenance is scheduled');

-- Oversell backstop.
insert into public.products (id, slug, title) values ('00000000-0000-0000-0000-0000000000a1', 'oversell-test', 'Oversell test');
insert into public.product_variants (id, product_id, sku, price_cents)
values ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000a1', 'OVERSELL-1', 100);
select throws_ok(
  $$ insert into public.inventory_levels (variant_id, location_id, on_hand, reserved)
     select '00000000-0000-0000-0000-0000000000a2', l.id, 1, 2 from public.inventory_locations l limit 1 $$,
  '23514', null, 'reserved can never exceed on_hand');

select * from finish();
rollback;
