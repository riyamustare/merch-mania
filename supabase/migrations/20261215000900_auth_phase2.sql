-- =============================================================================
-- Phase 2: authentication.
--   * hook_custom_access_token now also refuses NEW sign-ins through a login
--     method the admin disabled (layer 3 of the auth toggle, works even where
--     the Management API isn't reachable, e.g. local dev).
--   * auth_method_impact(): how many customers would be locked out.
--   * admin_update_auth_settings(): the only write path for auth_settings from
--     the admin; enforces typed confirmation when customers would be locked out
--     and writes an explicit audit entry with the impact numbers.
--   * staff_record_login(): last_login_at bookkeeping after MFA.
-- =============================================================================

-- Which login channel produced this token? Determined from what Supabase Auth
-- passes the hook (verified empirically against GoTrue):
--   'password'  + email claim       → email   (email + password)
--   'password'  + no email claim    → phone   (GoTrue reports a new phone signup's first token as 'password')
--   'otp'                           → phone   (email OTP/magic links are disabled: their email template
--                                              carries no link or code, see supabase/templates/magic_link.html)
--   'email/signup', 'recovery', 'email_change', 'invite' → email
--   'token_refresh' and anything else → null (not a new sign-in; existing sessions are not cut)
create or replace function private.login_channel(p_event jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_event ->> 'authentication_method' = 'password'
      then case when coalesce(p_event -> 'claims' ->> 'email', '') <> '' then 'email' else 'phone' end
    when p_event ->> 'authentication_method' = 'otp' then 'phone'
    when p_event ->> 'authentication_method' in ('email/signup', 'recovery', 'email_change', 'invite') then 'email'
    else null
  end;
$$;

create or replace function public.hook_custom_access_token(event jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (event ->> 'user_id')::uuid;
  v_claims  jsonb := coalesce(event -> 'claims', '{}'::jsonb);
  v_role    text;
  v_perms   jsonb;
  v_status  public.profile_status;
  v_channel text := private.login_channel(event);
  v_settings public.auth_settings;
begin
  select r.name,
         coalesce(jsonb_agg(rp.permission order by rp.permission) filter (where rp.permission is not null), '[]'::jsonb)
    into v_role, v_perms
    from public.staff_members s
    join public.staff_roles r on r.id = s.role_id
    left join public.role_permissions rp on rp.role_id = r.id
   where s.user_id = v_user_id and s.is_active
   group by r.name;

  if v_role is not null then
    -- Staff sign in on the admin with email + password + TOTP, independent of shopper settings.
    v_claims := jsonb_set(v_claims, '{staff_role}', to_jsonb(v_role));
    v_claims := jsonb_set(v_claims, '{permissions}', v_perms);
    return jsonb_set(event, '{claims}', v_claims);
  end if;

  select p.status into v_status from public.profiles p where p.id = v_user_id;
  if v_status = 'blocked' then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403, 'message', 'This account has been blocked. Please contact support.'));
  end if;

  if v_channel is not null then
    select * into v_settings from public.auth_settings where id;
    if v_channel = 'email' and not v_settings.email_enabled then
      return jsonb_build_object('error', jsonb_build_object(
        'http_code', 403, 'message', 'Sign in with email is currently disabled.'));
    end if;
    if v_channel = 'phone' and not v_settings.phone_enabled then
      return jsonb_build_object('error', jsonb_build_object(
        'http_code', 403, 'message', 'Sign in with phone is currently disabled.'));
    end if;
  end if;

  v_claims := v_claims - 'staff_role' - 'permissions';
  return jsonb_set(event, '{claims}', v_claims);
end;
$$;
revoke all on function public.hook_custom_access_token(jsonb) from public, anon, authenticated;
grant execute on function public.hook_custom_access_token(jsonb) to supabase_auth_admin;

-- -----------------------------------------------------------------------------
-- Lock-out impact
-- -----------------------------------------------------------------------------
-- "Can sign in with email" = confirmed email AND a password set (email login is
-- password-only). "Can sign in with phone" = confirmed phone. Staff excluded.
create or replace function private.compute_auth_method_impact()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with c as (
    select (u.email is not null and u.email <> '' and u.email_confirmed_at is not null
            and coalesce(u.encrypted_password, '') <> '') as can_email,
           (u.phone is not null and u.phone <> '' and u.phone_confirmed_at is not null) as can_phone
    from auth.users u
    where u.deleted_at is null
      and not exists (select 1 from public.staff_members s where s.user_id = u.id)
  )
  select jsonb_build_object(
    'total_customers', count(*),
    'email_capable',   count(*) filter (where can_email),
    'phone_capable',   count(*) filter (where can_phone),
    'email_only',      count(*) filter (where can_email and not can_phone),
    'phone_only',      count(*) filter (where can_phone and not can_email),
    'both',            count(*) filter (where can_email and can_phone)
  )
  from c;
$$;
revoke all on function private.compute_auth_method_impact() from public;

create or replace function public.auth_method_impact()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (private.has_permission('settings.auth') or private.has_permission('settings.read')) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  return private.compute_auth_method_impact();
end;
$$;
revoke all on function public.auth_method_impact() from public, anon;
grant execute on function public.auth_method_impact() to authenticated;

-- -----------------------------------------------------------------------------
-- The admin write path for auth settings
-- -----------------------------------------------------------------------------
-- Fully disabling a method that some customers rely on exclusively requires
-- p_confirmation = 'DISABLE EMAIL' / 'DISABLE PHONE'. Grace mode (method on,
-- signups off) never locks anyone out, so needs no confirmation.
create or replace function public.admin_update_auth_settings(
  p_email_enabled boolean,
  p_phone_enabled boolean,
  p_email_signup_enabled boolean,
  p_phone_signup_enabled boolean,
  p_require_email_verification boolean,
  p_require_phone_verification boolean,
  p_signup_enabled boolean,
  p_confirmation text default null)
returns public.auth_settings
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_old    public.auth_settings;
  v_new    public.auth_settings;
  v_impact jsonb;
begin
  if not private.has_permission('settings.auth') then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select * into v_old from public.auth_settings where id for update;
  v_impact := private.compute_auth_method_impact();

  if v_old.email_enabled and not p_email_enabled and (v_impact ->> 'email_only')::int > 0
     and coalesce(p_confirmation, '') <> 'DISABLE EMAIL' then
    raise exception 'confirmation required: % customers can only sign in with email', v_impact ->> 'email_only'
      using errcode = 'P0001', hint = 'Pass confirmation = DISABLE EMAIL';
  end if;
  if v_old.phone_enabled and not p_phone_enabled and (v_impact ->> 'phone_only')::int > 0
     and coalesce(p_confirmation, '') <> 'DISABLE PHONE' then
    raise exception 'confirmation required: % customers can only sign in with phone', v_impact ->> 'phone_only'
      using errcode = 'P0001', hint = 'Pass confirmation = DISABLE PHONE';
  end if;

  update public.auth_settings set
    email_enabled              = p_email_enabled,
    phone_enabled              = p_phone_enabled,
    email_signup_enabled       = p_email_signup_enabled,
    phone_signup_enabled       = p_phone_signup_enabled,
    require_email_verification = p_require_email_verification,
    require_phone_verification = p_require_phone_verification,
    signup_enabled             = p_signup_enabled,
    updated_by                 = (select auth.uid())
  where id
  returning * into v_new;

  -- Row-level before/after is captured by the generic audit trigger; this entry
  -- adds the business context (impact at the time of the change).
  perform private.write_audit('auth_settings.change', 'auth_settings', 'true',
    jsonb_build_object('settings', to_jsonb(v_old) - 'updated_at' - 'created_at'),
    jsonb_build_object('settings', to_jsonb(v_new) - 'updated_at' - 'created_at', 'impact', v_impact));

  return v_new;
end;
$$;
revoke all on function public.admin_update_auth_settings(boolean, boolean, boolean, boolean, boolean, boolean, boolean, text) from public, anon;
grant execute on function public.admin_update_auth_settings(boolean, boolean, boolean, boolean, boolean, boolean, boolean, text) to authenticated;

-- Admin server code calls this to log provider-sync outcomes (Management API).
create or replace function public.admin_log_auth_provider_sync(p_result jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.has_permission('settings.auth') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  perform private.write_audit('auth_settings.provider_sync', 'auth_settings', 'true', null, p_result);
end;
$$;
revoke all on function public.admin_log_auth_provider_sync(jsonb) from public, anon;
grant execute on function public.admin_log_auth_provider_sync(jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- Staff login bookkeeping (called after the MFA step succeeds)
-- -----------------------------------------------------------------------------
create or replace function public.staff_record_login()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_staff() then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  update public.staff_members set last_login_at = now() where user_id = (select auth.uid());
end;
$$;
revoke all on function public.staff_record_login() from public, anon;
grant execute on function public.staff_record_login() to authenticated;

-- staff_members.last_login_at changes on every login: don't audit that alone.
create or replace function private.audit_row_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pk     text := coalesce(tg_argv[0], 'id');
  v_before jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_after  jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
begin
  if current_setting('app.skip_audit', true) = 'on' and session_user in ('postgres', 'supabase_admin') then
    return null;
  end if;
  if tg_op = 'UPDATE'
     and (v_before - 'updated_at' - 'last_login_at') = (v_after - 'updated_at' - 'last_login_at') then
    return null; -- no-op or bookkeeping-only update
  end if;
  perform private.write_audit(
    lower(tg_op), tg_table_name, coalesce(v_after, v_before) ->> v_pk, v_before, v_after);
  return null;
end;
$$;

-- auth_settings is now written only through admin_update_auth_settings(), so the
-- typed-confirmation rule can't be bypassed with a plain UPDATE.
drop policy "settings.auth updates auth settings" on public.auth_settings;
