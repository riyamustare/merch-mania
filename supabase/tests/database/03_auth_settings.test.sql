-- Auth toggle: impact counts, typed confirmation, login-channel enforcement in
-- the access-token hook, signup enforcement in the before-user-created hook.
begin;
\ir _helpers.psql
select no_plan();

select tests.create_user('t3-owner@example.com') as owner \gset
select tests.create_user('t3-admin@example.com') as admin \gset
select tests.make_staff(:'owner', 'Owner');
select tests.make_staff(:'admin', 'Admin');

-- A phone-only customer (confirmed phone, no password) and an email-only one.
insert into auth.users (instance_id, id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-00000000f001', 'authenticated', 'authenticated',
        '19995550001', now(), '{"provider":"phone"}', '{}', now(), now());
select tests.create_user('t3-email@example.com') as email_user \gset
update auth.users set encrypted_password = 'x' where id = :'email_user';

-- ---------------------------------------------------------------- login channel mapping
select is(private.login_channel('{"authentication_method":"password","claims":{"email":"a@b.co"}}'), 'email', 'password + email claim → email');
select is(private.login_channel('{"authentication_method":"password","claims":{"email":"","phone":"1415"}}'), 'phone', 'password without email (phone signup) → phone');
select is(private.login_channel('{"authentication_method":"otp","claims":{"phone":"1415"}}'), 'phone', 'otp → phone');
select is(private.login_channel('{"authentication_method":"recovery","claims":{}}'), 'email', 'recovery → email');
select is(private.login_channel('{"authentication_method":"token_refresh","claims":{}}'), null, 'refresh is not a new sign-in');

-- ---------------------------------------------------------------- impact
select tests.authenticate_as(:'owner');
select ok((public.auth_method_impact() ->> 'phone_only')::int >= 1, 'impact counts phone-only customers');
select ok((public.auth_method_impact() ->> 'email_only')::int >= 1, 'impact counts email-only customers');
select ok(
  (select (i ->> 'email_only')::int + (i ->> 'phone_only')::int + (i ->> 'both')::int <= (i ->> 'total_customers')::int
          and (i ->> 'email_capable')::int = (i ->> 'email_only')::int + (i ->> 'both')::int
          and (i ->> 'phone_capable')::int = (i ->> 'phone_only')::int + (i ->> 'both')::int
   from (select public.auth_method_impact() as i) x),
  'impact buckets are consistent');

-- ---------------------------------------------------------------- typed confirmation
select throws_ok($$ select public.admin_update_auth_settings(true, false, true, false, true, true, true) $$,
  'P0001', null, 'disabling phone with phone-only customers requires confirmation');
select throws_ok($$ select public.admin_update_auth_settings(true, false, true, false, true, true, true, 'yes') $$,
  'P0001', null, 'wrong confirmation phrase is rejected');
select lives_ok($$ select public.admin_update_auth_settings(true, true, true, false, true, true, true) $$,
  'grace mode (signups off) needs no confirmation');
select lives_ok($$ select public.admin_update_auth_settings(true, false, true, false, true, true, true, 'DISABLE PHONE') $$,
  'disabling phone with the typed confirmation works');
select ok(exists (select 1 from public.audit_log where action = 'auth_settings.change' and (after -> 'impact') ? 'phone_only'),
  'change is audited with the impact numbers');

-- ---------------------------------------------------------------- permission checks
select tests.authenticate_as(:'admin');
select throws_ok($$ select public.admin_update_auth_settings(true, true, true, true, true, true, true) $$,
  '42501', null, 'admin role (no settings.auth) cannot change auth settings');
select tests.authenticate_as(:'owner', 'aal1');
select throws_ok($$ select public.auth_method_impact() $$, '42501', null, 'impact requires aal2');
select tests.authenticate_as(:'email_user');
select throws_ok($$ select public.auth_method_impact() $$, '42501', null, 'customers cannot read impact');

-- ---------------------------------------------------------------- hook enforcement (phone now disabled)
select tests.as_postgres();
select is(
  public.hook_custom_access_token(jsonb_build_object('user_id', '00000000-0000-0000-0000-00000000f001',
    'authentication_method', 'otp', 'claims', '{"phone":"19995550001"}'::jsonb)) -> 'error' ->> 'message',
  'Sign in with phone is currently disabled.', 'phone sign-in refused while phone is disabled');
select ok(
  not (public.hook_custom_access_token(jsonb_build_object('user_id', '00000000-0000-0000-0000-00000000f001',
    'authentication_method', 'token_refresh', 'claims', '{"phone":"19995550001"}'::jsonb)) ? 'error'),
  'existing sessions keep refreshing (only new sign-ins are refused)');
select ok(
  not (public.hook_custom_access_token(jsonb_build_object('user_id', :'email_user',
    'authentication_method', 'password', 'claims', '{"email":"t3-email@example.com"}'::jsonb)) ? 'error'),
  'email sign-in still works');
select is(
  public.hook_before_user_created('{"user":{"phone":"15550001","app_metadata":{"provider":"phone"}}}') -> 'error' ->> 'message',
  'Sign up with phone is currently disabled.', 'phone signup refused');

-- Email disabled: customers refused, staff unaffected.
update public.auth_settings set email_enabled = false, email_signup_enabled = false, phone_enabled = true, phone_signup_enabled = true;
select ok(
  public.hook_custom_access_token(jsonb_build_object('user_id', :'email_user',
    'authentication_method', 'password', 'claims', '{"email":"t3-email@example.com"}'::jsonb)) ? 'error',
  'customer email sign-in refused while email is disabled');
select ok(
  not (public.hook_custom_access_token(jsonb_build_object('user_id', :'owner',
    'authentication_method', 'password', 'claims', '{"email":"t3-owner@example.com"}'::jsonb)) ? 'error'),
  'staff can still sign in to the admin with email');
select ok(
  public.hook_before_user_created('{"user":{"email":"x@y.co","app_metadata":{"provider":"email"}}}') ? 'error',
  'email signup refused');
select ok(
  not (public.hook_before_user_created('{"user":{"email":"new.staff@example.com","app_metadata":{"provider":"email","staff_invite":true}}}') ? 'error'),
  'staff invites bypass shopper signup settings');
select ok(
  public.hook_before_user_created('{"user":{"email":"x@gmail.com","app_metadata":{"provider":"google"}}}') ? 'error',
  'SSO signup from a non-allow-listed domain is refused');

select * from finish();
rollback;
