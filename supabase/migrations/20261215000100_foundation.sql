-- =============================================================================
-- Foundation: extensions, private schema, enums, shared helper functions.
-- Conventions used by every later migration:
--   * Every table in `public` has RLS enabled (enforced by tests/database/00_schema.test.sql).
--   * Every FK column and every column used in filters/sorts/policies is indexed.
--   * Policies call auth helpers wrapped in a scalar sub-select, e.g.
--       using ((select private.has_permission('orders.read')))
--     so Postgres evaluates them once per statement (InitPlan) instead of per row.
--   * security definer functions always pin `set search_path = ''` and fully qualify names.
-- =============================================================================

create extension if not exists pg_trgm with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pgmq;

create schema if not exists private;
revoke all on schema private from public;
-- Roles need USAGE so RLS policies can call private.* helpers. The schema is NOT
-- exposed through PostgREST, so these functions can't be called over the API.
grant usage on schema private to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Enums
-- -----------------------------------------------------------------------------
create type public.product_status      as enum ('draft', 'active', 'archived');
create type public.profile_status      as enum ('active', 'blocked');
create type public.delivery_type       as enum ('standard', 'express', 'same_day', 'scheduled', 'pickup', 'local_courier', 'freight', 'custom');
create type public.order_status        as enum ('pending', 'confirmed', 'processing', 'completed', 'cancelled');
create type public.payment_status      as enum ('pending', 'authorized', 'paid', 'partially_refunded', 'refunded', 'failed', 'voided');
create type public.fulfillment_status  as enum ('unfulfilled', 'packed', 'shipped', 'delivered', 'ready_for_pickup', 'picked_up', 'returned', 'cancelled');
create type public.payment_record_status as enum ('pending', 'requires_action', 'authorized', 'succeeded', 'failed', 'cancelled', 'refunded', 'partially_refunded');
create type public.refund_status       as enum ('pending', 'succeeded', 'failed');
create type public.return_status       as enum ('requested', 'approved', 'rejected', 'received', 'completed', 'cancelled');
create type public.discount_type       as enum ('percent', 'fixed', 'free_shipping', 'bxgy');
create type public.notification_channel as enum ('email', 'sms');
create type public.content_block_type  as enum ('banner', 'home_section', 'page');

-- -----------------------------------------------------------------------------
-- updated_at maintenance
-- -----------------------------------------------------------------------------
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Attaches the updated_at trigger to every public table that has an updated_at
-- column. Idempotent; each migration calls it at the end.
create or replace function private.ensure_updated_at_triggers()
returns void
language plpgsql
set search_path = ''
as $$
declare
  r record;
begin
  for r in
    select c.table_name
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public'
      and c.column_name = 'updated_at'
      and t.table_type = 'BASE TABLE'
  loop
    execute format(
      'create or replace trigger set_updated_at before update on public.%I
         for each row execute function private.set_updated_at()', r.table_name);
  end loop;
end;
$$;

-- Defence in depth on top of RLS: the anon role never writes tables directly
-- (guest flows go through security definer RPCs), and nobody but the owner may
-- TRUNCATE (TRUNCATE bypasses RLS). Idempotent; each migration calls it at the end.
create or replace function private.harden_grants()
returns void
language plpgsql
set search_path = ''
as $$
begin
  execute 'revoke insert, update, delete, truncate on all tables in schema public from anon';
  execute 'revoke truncate, trigger, references on all tables in schema public from authenticated';
  execute 'revoke truncate on all tables in schema public from service_role';
end;
$$;

-- -----------------------------------------------------------------------------
-- JWT helpers (no table access; safe as security invoker)
-- -----------------------------------------------------------------------------

-- True when the current session passed MFA (Authenticator Assurance Level 2).
create or replace function private.is_aal2()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

-- Permission strings added to the JWT by public.hook_custom_access_token.
create or replace function private.jwt_permissions()
returns text[]
language sql
stable
set search_path = ''
as $$
  select coalesce(
    array(select jsonb_array_elements_text(
      case when jsonb_typeof(auth.jwt() -> 'permissions') = 'array'
           then auth.jwt() -> 'permissions' else '[]'::jsonb end)),
    '{}'::text[]);
$$;
