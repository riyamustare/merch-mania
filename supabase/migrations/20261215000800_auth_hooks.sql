-- =============================================================================
-- Supabase Auth hooks
--   * hook_custom_access_token: adds staff_role + permissions claims; refuses
--     tokens for blocked customers (blocks login AND refresh).
--   * hook_before_user_created: final guard rejecting signups through a login
--     method an admin has disabled in public.auth_settings.
-- Both are wired in supabase/config.jsonc (auth.hook.*) and must be enabled in
-- the hosted project's Auth → Hooks settings.
-- =============================================================================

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
begin
  select r.name,
         coalesce(jsonb_agg(rp.permission order by rp.permission) filter (where rp.permission is not null), '[]'::jsonb)
    into v_role, v_perms
    from public.staff_members s
    join public.staff_roles r on r.id = s.role_id
    left join public.role_permissions rp on rp.role_id = r.id
   where s.user_id = v_user_id and s.is_active
   group by r.name;

  if v_role is null then
    select p.status into v_status from public.profiles p where p.id = v_user_id;
    if v_status = 'blocked' then
      return jsonb_build_object('error', jsonb_build_object(
        'http_code', 403, 'message', 'This account has been blocked. Please contact support.'));
    end if;
    v_claims := v_claims - 'staff_role' - 'permissions';
  else
    v_claims := jsonb_set(v_claims, '{staff_role}', to_jsonb(v_role));
    v_claims := jsonb_set(v_claims, '{permissions}', v_perms);
  end if;

  return jsonb_set(event, '{claims}', v_claims);
end;
$$;

create or replace function public.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s          public.auth_settings;
  v_user     jsonb := coalesce(event -> 'user', '{}'::jsonb);
  v_provider text := coalesce(v_user -> 'app_metadata' ->> 'provider', '');
  v_email    text := lower(coalesce(v_user ->> 'email', ''));
  v_domain   text := split_part(v_email, '@', 2);
begin
  -- Staff invited through the Admin API (service role only can set app_metadata).
  if coalesce((v_user -> 'app_metadata' ->> 'staff_invite')::boolean, false) then
    return '{}'::jsonb;
  end if;

  select * into s from public.auth_settings where id;

  -- Staff SSO providers: only allow-listed work domains may sign up.
  if v_provider in ('google', 'azure', 'workos', 'keycloak') then
    if v_domain <> '' and v_domain = any (s.staff_sso_domains) then
      return '{}'::jsonb;
    end if;
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403, 'message', 'Sign up with this provider is not allowed.'));
  end if;

  if not s.signup_enabled then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403, 'message', 'Sign ups are currently disabled.'));
  end if;

  if v_provider = 'email' and not (s.email_enabled and s.email_signup_enabled) then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403, 'message', 'Sign up with email is currently disabled.'));
  end if;

  if v_provider = 'phone' and not (s.phone_enabled and s.phone_signup_enabled) then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403, 'message', 'Sign up with phone is currently disabled.'));
  end if;

  if v_provider not in ('email', 'phone') then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403, 'message', 'Sign up method not allowed.'));
  end if;

  return '{}'::jsonb;
end;
$$;

-- Only Supabase Auth may call the hooks; they must not be reachable via /rpc.
revoke all on function public.hook_custom_access_token(jsonb) from public, anon, authenticated;
revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
grant execute on function public.hook_custom_access_token(jsonb) to supabase_auth_admin;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
grant usage on schema public to supabase_auth_admin;
