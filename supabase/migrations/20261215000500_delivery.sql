-- =============================================================================
-- Delivery: methods, zones, pickup points, slots, group/account settings.
-- Resolution logic (get_available_delivery_methods) lands in phase 4.
-- =============================================================================

create table public.delivery_methods (
  id              uuid primary key default gen_random_uuid(),
  code            text not null unique check (code ~ '^[a-z0-9_]{1,40}$'),
  name            text not null check (length(name) between 1 and 100),
  description     text not null default '',
  type            public.delivery_type not null,
  base_fee_cents  integer not null default 0 check (base_fee_cents >= 0),
  free_over_cents integer check (free_over_cents >= 0),
  eta_min_days    integer not null default 0 check (eta_min_days >= 0),
  eta_max_days    integer not null default 0,
  is_active       boolean not null default true,
  sort_order      integer not null default 0,
  -- Cart rules etc.: {"max_weight_g": 30000, "excluded_product_ids": [...], "cutoff_time": "14:00"}
  config          jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (eta_max_days >= eta_min_days)
);
create index delivery_methods_active_sort_idx on public.delivery_methods (is_active, sort_order);

create table public.delivery_zones (
  id              uuid primary key default gen_random_uuid(),
  name            text not null unique,
  countries       text[] not null default '{}',
  regions         text[] not null default '{}',
  -- Postgres regex patterns matched against the normalised postal code, e.g. '^94[0-9]{3}$'.
  postal_patterns text[] not null default '{}',
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index delivery_zones_countries_idx on public.delivery_zones using gin (countries);

create table public.delivery_method_zones (
  method_id          uuid not null references public.delivery_methods (id) on delete cascade,
  zone_id            uuid not null references public.delivery_zones (id) on delete cascade,
  fee_override_cents integer check (fee_override_cents >= 0),
  is_available       boolean not null default true,
  primary key (method_id, zone_id)
);
create index delivery_method_zones_zone_idx on public.delivery_method_zones (zone_id);

create table public.pickup_locations (
  id          uuid primary key default gen_random_uuid(),
  method_id   uuid references public.delivery_methods (id) on delete set null,
  name        text not null,
  address     jsonb not null default '{}'::jsonb,
  hours       jsonb not null default '{}'::jsonb,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index pickup_locations_method_idx on public.pickup_locations (method_id);

create table public.delivery_slots (
  id         uuid primary key default gen_random_uuid(),
  method_id  uuid not null references public.delivery_methods (id) on delete cascade,
  date       date not null,
  start_time time not null,
  end_time   time not null,
  capacity   integer not null check (capacity > 0),
  booked     integer not null default 0 check (booked >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_time > start_time),
  -- Atomic booking does `booked = booked + 1 where booked < capacity`; this is the backstop.
  constraint delivery_slots_not_overbooked check (booked <= capacity),
  unique (method_id, date, start_time)
);
create index delivery_slots_date_idx on public.delivery_slots (date, method_id);

-- Shared shape for group- and account-level overrides.
create table public.group_delivery_settings (
  customer_group_id  uuid primary key references public.customer_groups (id) on delete cascade,
  allowed_method_ids uuid[],          -- null = inherit (all globally active methods)
  default_method_id  uuid references public.delivery_methods (id) on delete set null,
  fee_override_cents integer check (fee_override_cents >= 0),
  free_shipping      boolean not null default false,
  cod_allowed        boolean not null default true,
  notes              text not null default '',
  updated_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index group_delivery_settings_default_method_idx on public.group_delivery_settings (default_method_id);
create index group_delivery_settings_updated_by_idx on public.group_delivery_settings (updated_by);

create table public.account_delivery_settings (
  profile_id         uuid primary key references public.profiles (id) on delete cascade,
  allowed_method_ids uuid[],          -- null = inherit from group, then global
  default_method_id  uuid references public.delivery_methods (id) on delete set null,
  fee_override_cents integer check (fee_override_cents >= 0),
  free_shipping      boolean not null default false,
  cod_allowed        boolean,         -- null = inherit from group
  notes              text not null default '', -- internal: "gate code 1234", "call before delivery"
  updated_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index account_delivery_settings_default_method_idx on public.account_delivery_settings (default_method_id);
create index account_delivery_settings_updated_by_idx on public.account_delivery_settings (updated_by);

alter table public.profiles
  add constraint profiles_preferred_delivery_method_fkey
  foreign key (preferred_delivery_method_id) references public.delivery_methods (id) on delete set null;
create index profiles_preferred_delivery_method_idx on public.profiles (preferred_delivery_method_id);

-- uuid[] can't carry a foreign key: validate that every id is a real method, and
-- that the default method is one of the allowed ones.
create or replace function private.validate_delivery_settings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.allowed_method_ids is not null then
    if exists (
      select 1 from unnest(new.allowed_method_ids) as m(id)
      where not exists (select 1 from public.delivery_methods dm where dm.id = m.id)
    ) then
      raise exception 'allowed_method_ids contains an unknown delivery method' using errcode = '23503';
    end if;
    new.allowed_method_ids := array(select distinct unnest(new.allowed_method_ids));
    if new.default_method_id is not null and not (new.default_method_id = any (new.allowed_method_ids)) then
      raise exception 'default_method_id must be one of allowed_method_ids' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.validate_delivery_settings() from public;

create trigger validate_delivery_settings before insert or update on public.group_delivery_settings
  for each row execute function private.validate_delivery_settings();
create trigger validate_delivery_settings before insert or update on public.account_delivery_settings
  for each row execute function private.validate_delivery_settings();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
alter table public.delivery_methods          enable row level security;
alter table public.delivery_zones            enable row level security;
alter table public.delivery_method_zones     enable row level security;
alter table public.pickup_locations          enable row level security;
alter table public.delivery_slots            enable row level security;
alter table public.group_delivery_settings   enable row level security;
alter table public.account_delivery_settings enable row level security;

create policy "public reads active methods" on public.delivery_methods
  for select to anon, authenticated
  using (is_active or (select private.has_permission('delivery.read')));
create policy "delivery.manage writes methods (insert)" on public.delivery_methods
  for insert to authenticated with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes methods (update)" on public.delivery_methods
  for update to authenticated using ((select private.has_permission('delivery.manage'))) with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes methods (delete)" on public.delivery_methods
  for delete to authenticated using ((select private.has_permission('delivery.manage')));

create policy "public reads active zones" on public.delivery_zones
  for select to anon, authenticated
  using (is_active or (select private.has_permission('delivery.read')));
create policy "delivery.manage writes zones (insert)" on public.delivery_zones
  for insert to authenticated with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes zones (update)" on public.delivery_zones
  for update to authenticated using ((select private.has_permission('delivery.manage'))) with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes zones (delete)" on public.delivery_zones
  for delete to authenticated using ((select private.has_permission('delivery.manage')));

create policy "public reads method zones" on public.delivery_method_zones
  for select to anon, authenticated using (true);
create policy "delivery.manage writes method zones (insert)" on public.delivery_method_zones
  for insert to authenticated with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes method zones (update)" on public.delivery_method_zones
  for update to authenticated using ((select private.has_permission('delivery.manage'))) with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes method zones (delete)" on public.delivery_method_zones
  for delete to authenticated using ((select private.has_permission('delivery.manage')));

create policy "public reads active pickup locations" on public.pickup_locations
  for select to anon, authenticated
  using (is_active or (select private.has_permission('delivery.read')));
create policy "delivery.manage writes pickup locations (insert)" on public.pickup_locations
  for insert to authenticated with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes pickup locations (update)" on public.pickup_locations
  for update to authenticated using ((select private.has_permission('delivery.manage'))) with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes pickup locations (delete)" on public.pickup_locations
  for delete to authenticated using ((select private.has_permission('delivery.manage')));

create policy "public reads upcoming slots" on public.delivery_slots
  for select to anon, authenticated
  using (date >= current_date or (select private.has_permission('delivery.read')));
create policy "delivery.manage writes slots (insert)" on public.delivery_slots
  for insert to authenticated with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes slots (update)" on public.delivery_slots
  for update to authenticated using ((select private.has_permission('delivery.manage'))) with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes slots (delete)" on public.delivery_slots
  for delete to authenticated using ((select private.has_permission('delivery.manage')));

create policy "staff read group delivery settings" on public.group_delivery_settings
  for select to authenticated
  using ((select private.has_permission('delivery.read')) or (select private.has_permission('customers.read')));
create policy "delivery.manage writes group delivery settings (insert)" on public.group_delivery_settings
  for insert to authenticated with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes group delivery settings (update)" on public.group_delivery_settings
  for update to authenticated using ((select private.has_permission('delivery.manage'))) with check ((select private.has_permission('delivery.manage')));
create policy "delivery.manage writes group delivery settings (delete)" on public.group_delivery_settings
  for delete to authenticated using ((select private.has_permission('delivery.manage')));

-- Customers never read this table directly (it holds internal notes); the
-- resolution RPC applies it on their behalf.
create policy "customers.read reads account delivery settings" on public.account_delivery_settings
  for select to authenticated using ((select private.has_permission('customers.read')));
create policy "customers.edit_delivery writes account delivery settings (insert)" on public.account_delivery_settings
  for insert to authenticated with check ((select private.has_permission('customers.edit_delivery')));
create policy "customers.edit_delivery writes account delivery settings (update)" on public.account_delivery_settings
  for update to authenticated using ((select private.has_permission('customers.edit_delivery'))) with check ((select private.has_permission('customers.edit_delivery')));
create policy "customers.edit_delivery writes account delivery settings (delete)" on public.account_delivery_settings
  for delete to authenticated using ((select private.has_permission('customers.edit_delivery')));

select private.ensure_updated_at_triggers();
select private.harden_grants();
