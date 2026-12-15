-- =============================================================================
-- Audit log (append-only, partitioned), webhooks, notification templates,
-- content blocks, and the generic audit trigger.
-- =============================================================================

create table public.audit_log (
  id          uuid not null default gen_random_uuid(),
  actor_id    uuid,          -- no FK: the trail must survive user deletion
  actor_role  text,          -- staff role name at time of action ('service_role' for jobs)
  action      text not null, -- e.g. 'insert' | 'update' | 'delete' | 'auth_settings.toggle'
  entity_type text not null,
  entity_id   text,
  before      jsonb,
  after       jsonb,
  ip          inet,
  user_agent  text,
  request_id  text,
  created_at  timestamptz not null default now(),
  primary key (id, created_at)
) partition by range (created_at);
create index audit_log_entity_idx  on public.audit_log (entity_type, entity_id, created_at desc);
create index audit_log_actor_idx   on public.audit_log (actor_id, created_at desc);
create index audit_log_action_idx  on public.audit_log (action, created_at desc);
create index audit_log_created_idx on public.audit_log (created_at desc);
create table private.audit_log_default partition of public.audit_log default;
alter table private.audit_log_default enable row level security;
revoke all on private.audit_log_default from anon, authenticated;
select private.ensure_monthly_partitions('audit_log', (now() - interval '1 month')::date, 3);

-- Append-only: block UPDATE/DELETE for everyone (incl. service_role). Retention
-- is handled by detaching/dropping old partitions as the table owner.
create or replace function private.forbid_audit_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_log is append-only' using errcode = '42501';
end;
$$;
create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function private.forbid_audit_mutation();
revoke update, delete, truncate on public.audit_log from anon, authenticated, service_role;

-- Request context written by PostgREST. Missing/garbled headers never break a write.
create or replace function private.request_header(p_name text)
returns text
language plpgsql
stable
set search_path = ''
as $$
begin
  return nullif(current_setting('request.headers', true), '')::json ->> p_name;
exception when others then
  return null;
end;
$$;

-- Records who did something. For the service role (jobs, trusted server code)
-- the caller may pass the human actor in the `x-actor-id` header; that header
-- is ignored for every other role so a user can't forge an actor.
create or replace function private.write_audit(
  p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role  text := coalesce(auth.jwt() ->> 'role', current_user);
  v_actor uuid := auth.uid();
  v_ip    text := split_part(coalesce(private.request_header('x-forwarded-for'), ''), ',', 1);
begin
  if v_actor is null and v_role = 'service_role' then
    begin
      v_actor := nullif(private.request_header('x-actor-id'), '')::uuid;
    exception when others then
      v_actor := null;
    end;
  end if;

  insert into public.audit_log (actor_id, actor_role, action, entity_type, entity_id, before, after, ip, user_agent, request_id)
  values (
    v_actor,
    coalesce(auth.jwt() ->> 'staff_role', v_role),
    p_action, p_entity_type, p_entity_id, p_before, p_after,
    case when trim(v_ip) ~ '^[0-9a-fA-F:.]+$' then trim(v_ip)::inet end,
    left(private.request_header('user-agent'), 500),
    left(private.request_header('x-request-id'), 100)
  );
end;
$$;
revoke all on function private.write_audit(text, text, text, jsonb, jsonb) from public;

-- Generic row-change audit trigger. TG_ARGV[0] = primary key column (default 'id').
-- Seeding as postgres can set `app.skip_audit = on` to avoid audit noise.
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
  if tg_op = 'UPDATE' and (v_before - 'updated_at') = (v_after - 'updated_at') then
    return null; -- no-op update
  end if;
  perform private.write_audit(
    lower(tg_op), tg_table_name, coalesce(v_after, v_before) ->> v_pk, v_before, v_after);
  return null;
end;
$$;
revoke all on function private.audit_row_change() from public;

do $$
declare
  t record;
begin
  for t in
    select * from (values
      ('store_settings', 'id', 'insert or update or delete'),
      ('auth_settings', 'id', 'insert or update or delete'),
      ('feature_flags', 'key', 'insert or update or delete'),
      ('staff_roles', 'id', 'insert or update or delete'),
      ('role_permissions', 'role_id', 'insert or update or delete'),
      ('staff_members', 'user_id', 'insert or update or delete'),
      ('customer_groups', 'id', 'insert or update or delete'),
      ('profiles', 'id', 'update or delete'),
      ('customer_internal', 'profile_id', 'insert or update or delete'),
      ('products', 'id', 'insert or update or delete'),
      ('product_variants', 'id', 'insert or update or delete'),
      ('categories', 'id', 'insert or update or delete'),
      ('inventory_locations', 'id', 'insert or update or delete'),
      ('delivery_methods', 'id', 'insert or update or delete'),
      ('delivery_zones', 'id', 'insert or update or delete'),
      ('delivery_method_zones', 'method_id', 'insert or update or delete'),
      ('pickup_locations', 'id', 'insert or update or delete'),
      ('group_delivery_settings', 'customer_group_id', 'insert or update or delete'),
      ('account_delivery_settings', 'profile_id', 'insert or update or delete'),
      ('discounts', 'id', 'insert or update or delete'),
      ('refunds', 'id', 'insert or update'),
      ('returns', 'id', 'insert or update')
    ) as v(tbl, pk, ops)
  loop
    execute format(
      'create trigger audit_row_change after %s on public.%I
         for each row execute function private.audit_row_change(%L)', t.ops, t.tbl, t.pk);
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- Webhooks (idempotent processing), notifications, content
-- -----------------------------------------------------------------------------
create table public.webhook_events (
  id           uuid primary key default gen_random_uuid(),
  provider     text not null,
  event_id     text not null,
  type         text not null default '',
  payload      jsonb not null,
  received_at  timestamptz not null default now(),
  processed_at timestamptz,
  attempts     integer not null default 0,
  error        text,
  unique (provider, event_id)
);
create index webhook_events_unprocessed_idx on public.webhook_events (received_at) where processed_at is null;

create table public.notification_templates (
  key        text not null check (key ~ '^[a-z0-9_.]+$'),
  channel    public.notification_channel not null,
  subject    text not null default '',
  body       text not null,
  is_active  boolean not null default true,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (key, channel)
);
create index notification_templates_updated_by_idx on public.notification_templates (updated_by);

create table public.content_blocks (
  id         uuid primary key default gen_random_uuid(),
  key        text not null unique check (key ~ '^[a-z0-9_.-]+$'),
  type       public.content_block_type not null,
  title      text not null default '',
  slug       text unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  body       jsonb not null default '{}'::jsonb,
  is_active  boolean not null default true,
  starts_at  timestamptz,
  ends_at    timestamptz,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index content_blocks_type_active_idx on public.content_blocks (type, is_active, sort_order);

alter table public.audit_log              enable row level security;
alter table public.webhook_events         enable row level security;
alter table public.notification_templates enable row level security;
alter table public.content_blocks         enable row level security;

-- No insert policy: rows are only written by private.write_audit (security definer).
create policy "audit.read reads audit log" on public.audit_log
  for select to authenticated using ((select private.has_permission('audit.read')));

-- Written only by edge functions with the service role.
create policy "jobs.read reads webhook events" on public.webhook_events
  for select to authenticated using ((select private.has_permission('jobs.read')));

create policy "staff read templates" on public.notification_templates
  for select to authenticated
  using ((select private.has_permission('settings.read')) or (select private.has_permission('settings.notifications')));
create policy "settings.notifications writes templates (insert)" on public.notification_templates
  for insert to authenticated with check ((select private.has_permission('settings.notifications')));
create policy "settings.notifications writes templates (update)" on public.notification_templates
  for update to authenticated using ((select private.has_permission('settings.notifications'))) with check ((select private.has_permission('settings.notifications')));
create policy "settings.notifications writes templates (delete)" on public.notification_templates
  for delete to authenticated using ((select private.has_permission('settings.notifications')));

create policy "public reads live content" on public.content_blocks
  for select to anon, authenticated
  using ((is_active and (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at > now()))
         or (select private.has_permission('content.write')));
create policy "content.write writes content (insert)" on public.content_blocks
  for insert to authenticated with check ((select private.has_permission('content.write')));
create policy "content.write writes content (update)" on public.content_blocks
  for update to authenticated using ((select private.has_permission('content.write'))) with check ((select private.has_permission('content.write')));
create policy "content.write writes content (delete)" on public.content_blocks
  for delete to authenticated using ((select private.has_permission('content.write')));

create trigger audit_row_change after insert or update or delete on public.notification_templates
  for each row execute function private.audit_row_change('key');
create trigger audit_row_change after insert or update or delete on public.content_blocks
  for each row execute function private.audit_row_change('id');

-- -----------------------------------------------------------------------------
-- Scheduled maintenance
-- -----------------------------------------------------------------------------
create or replace function private.maintain_partitions()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.ensure_monthly_partitions('order_events', date_trunc('month', now())::date, 3);
  perform private.ensure_monthly_partitions('audit_log', date_trunc('month', now())::date, 3);
end;
$$;
revoke all on function private.maintain_partitions() from public;

select cron.schedule('maintain-partitions', '15 3 * * *', 'select private.maintain_partitions()');

insert into public.notification_templates (key, channel, subject, body) values
  ('order.confirmation', 'email', 'Your order {{order_number}} is confirmed', 'Hi {{name}}, thanks for your order {{order_number}}. Total: {{total}}.'),
  ('order.confirmation', 'sms',   '',                                         'Order {{order_number}} confirmed. Total {{total}}.'),
  ('order.shipped',      'email', 'Order {{order_number}} has shipped',       'Hi {{name}}, your order {{order_number}} is on its way.'),
  ('order.shipped',      'sms',   '',                                         'Order {{order_number}} has shipped.'),
  ('staff.low_stock',    'email', 'Low stock: {{sku}}',                       '{{title}} ({{sku}}) has {{available}} units left.');

select private.ensure_updated_at_triggers();
select private.harden_grants();
