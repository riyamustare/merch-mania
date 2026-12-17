-- Load-test fixture for admin-orders.js. STAGING ONLY.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/load/fixtures/admin.sql
-- Idempotent: re-run before every run.
--
-- 30 staff accounts loadstaff01..30@example.com (Order manager), password
-- Password123! (the seed's dev password; never create these in production).
-- Their TOTP factors and sessions are removed, so the k6 setup() can sign in
-- and enrol a fresh factor (staff sessions must be aal2).
begin;

create temp table load_staff on commit drop as
select format('loadstaff%s@example.com', lpad(g::text, 2, '0')) as email from generate_series(1, 30) g;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current,
  phone_change, phone_change_token, reauthentication_token)
select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', s.email,
       extensions.crypt('Password123!', extensions.gen_salt('bf', 6)), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Load Staff"}'::jsonb, now(), now(),
       '', '', '', '', '', '', '', ''
  from load_staff s
 where not exists (select 1 from auth.users u where u.email = s.email);

insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select u.id::text, u.id, jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true), 'email', now(), now(), now()
  from auth.users u join load_staff s on s.email = u.email
on conflict do nothing;

insert into public.staff_members (user_id, role_id)
select u.id, (select id from public.staff_roles where name = 'Order manager')
  from auth.users u join load_staff s on s.email = u.email
on conflict (user_id) do update set role_id = excluded.role_id, is_active = true;

delete from auth.mfa_factors f using auth.users u, load_staff s where f.user_id = u.id and u.email = s.email;
delete from auth.sessions x using auth.users u, load_staff s where x.user_id = u.id and u.email = s.email;

commit;
