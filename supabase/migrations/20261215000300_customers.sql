-- =============================================================================
-- Customers: groups, profiles (1:1 with auth.users), internal notes, addresses.
-- =============================================================================

create table public.customer_groups (
  id                       uuid primary key default gen_random_uuid(),
  name                     text not null unique,
  description              text not null default '',
  default_discount_percent numeric(5, 2) not null default 0 check (default_discount_percent between 0 and 100),
  is_default               boolean not null default false,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
-- At most one default group (new signups land in it).
create unique index customer_groups_one_default_idx on public.customer_groups (is_default) where is_default;

create table public.profiles (
  id                           uuid primary key references auth.users (id) on delete cascade,
  full_name                    text not null default '' check (length(full_name) <= 200),
  -- Mirrors of auth.users (kept in sync by trigger). Changing them goes through
  -- Supabase Auth so they are always verified; customers can't edit them here.
  email                        text check (email = lower(email)),
  email_verified               boolean not null default false,
  phone                        text check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  phone_verified               boolean not null default false,
  customer_group_id            uuid references public.customer_groups (id) on delete set null,
  status                       public.profile_status not null default 'active',
  preferred_delivery_method_id uuid, -- FK added in the delivery migration
  anonymized_at                timestamptz,
  created_at                   timestamptz not null default now(),
  updated_at                   timestamptz not null default now()
);
create index profiles_customer_group_id_idx on public.profiles (customer_group_id);
create index profiles_status_idx on public.profiles (status) where status <> 'active';
create unique index profiles_email_idx on public.profiles (email) where email is not null;
create unique index profiles_phone_idx on public.profiles (phone) where phone is not null;
create index profiles_created_at_idx on public.profiles (created_at desc, id desc);
create index profiles_full_name_trgm_idx on public.profiles using gin (full_name extensions.gin_trgm_ops);
create index profiles_email_trgm_idx on public.profiles using gin (email extensions.gin_trgm_ops);

-- Staff-only data about a customer. Kept out of `profiles` because customers can
-- read their own profile row and must never see internal tags/notes.
create table public.customer_internal (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  tags       text[] not null default '{}',
  notes      text not null default '',
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index customer_internal_tags_idx on public.customer_internal using gin (tags);
create index customer_internal_updated_by_idx on public.customer_internal (updated_by);

create table public.addresses (
  id          uuid primary key default gen_random_uuid(),
  profile_id  uuid not null references public.profiles (id) on delete cascade,
  label       text not null default '' check (length(label) <= 50),
  full_name   text not null check (length(full_name) between 1 and 200),
  phone       text check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  line1       text not null check (length(line1) between 1 and 200),
  line2       text check (length(line2) <= 200),
  city        text not null check (length(city) between 1 and 100),
  region      text check (length(region) <= 100),
  postal_code text check (length(postal_code) <= 20),
  country     char(2) not null check (country ~ '^[A-Z]{2}$'),
  lat         double precision check (lat between -90 and 90),
  lng         double precision check (lng between -180 and 180),
  is_default  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index addresses_profile_id_idx on public.addresses (profile_id);
create unique index addresses_one_default_per_profile_idx on public.addresses (profile_id) where is_default;

-- -----------------------------------------------------------------------------
-- Keep profiles in sync with auth.users
-- -----------------------------------------------------------------------------
create or replace function private.sync_profile_from_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_phone text := case when new.phone is null or new.phone = '' then null
                       when left(new.phone, 1) = '+' then new.phone
                       else '+' || new.phone end;
begin
  insert into public.profiles (id, email, email_verified, phone, phone_verified, full_name, customer_group_id)
  values (
    new.id,
    lower(nullif(new.email, '')),
    new.email_confirmed_at is not null,
    v_phone,
    new.phone_confirmed_at is not null,
    coalesce(left(new.raw_user_meta_data ->> 'full_name', 200), ''),
    (select g.id from public.customer_groups g where g.is_default limit 1)
  )
  on conflict (id) do update set
    email          = excluded.email,
    email_verified = excluded.email_verified,
    phone          = excluded.phone,
    phone_verified = excluded.phone_verified;
  return new;
end;
$$;
revoke all on function private.sync_profile_from_auth_user() from public;

create trigger on_auth_user_changed
  after insert or update of email, phone, email_confirmed_at, phone_confirmed_at on auth.users
  for each row execute function private.sync_profile_from_auth_user();

-- Customers editing their own profile through the API may only change
-- full_name and preferred_delivery_method_id. Staff with customers.edit (and
-- trusted server code running as postgres/service_role) may change the rest.
create or replace function private.guard_profile_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and not private.has_permission('customers.edit') then
    if new.email is distinct from old.email
       or new.email_verified is distinct from old.email_verified
       or new.phone is distinct from old.phone
       or new.phone_verified is distinct from old.phone_verified
       or new.customer_group_id is distinct from old.customer_group_id
       or new.status is distinct from old.status
       or new.anonymized_at is distinct from old.anonymized_at
       or new.id is distinct from old.id then
      raise exception 'not allowed to change protected profile fields' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger guard_profile_update
  before update on public.profiles
  for each row execute function private.guard_profile_update();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
alter table public.customer_groups   enable row level security;
alter table public.profiles          enable row level security;
alter table public.customer_internal enable row level security;
alter table public.addresses         enable row level security;

create policy "staff read groups" on public.customer_groups
  for select to authenticated using ((select private.is_staff()));
create policy "customers.edit writes groups (insert)" on public.customer_groups
  for insert to authenticated with check ((select private.has_permission('customers.edit')));
create policy "customers.edit writes groups (update)" on public.customer_groups
  for update to authenticated using ((select private.has_permission('customers.edit'))) with check ((select private.has_permission('customers.edit')));
create policy "customers.edit writes groups (delete)" on public.customer_groups
  for delete to authenticated using ((select private.has_permission('customers.edit')));

create policy "own profile or customers.read" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or (select private.has_permission('customers.read')));
create policy "own profile or customers.edit updates" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()) or (select private.has_permission('customers.edit')))
  with check (id = (select auth.uid()) or (select private.has_permission('customers.edit')));

create policy "customers.read reads internal" on public.customer_internal
  for select to authenticated using ((select private.has_permission('customers.read')));
create policy "customers.edit writes internal (insert)" on public.customer_internal
  for insert to authenticated with check ((select private.has_permission('customers.edit')));
create policy "customers.edit writes internal (update)" on public.customer_internal
  for update to authenticated using ((select private.has_permission('customers.edit'))) with check ((select private.has_permission('customers.edit')));
create policy "customers.edit writes internal (delete)" on public.customer_internal
  for delete to authenticated using ((select private.has_permission('customers.edit')));

create policy "own addresses or customers.read" on public.addresses
  for select to authenticated
  using (profile_id = (select auth.uid()) or (select private.has_permission('customers.read')));
create policy "own addresses or customers.edit insert" on public.addresses
  for insert to authenticated
  with check (profile_id = (select auth.uid()) or (select private.has_permission('customers.edit')));
create policy "own addresses or customers.edit update" on public.addresses
  for update to authenticated
  using (profile_id = (select auth.uid()) or (select private.has_permission('customers.edit')))
  with check (profile_id = (select auth.uid()) or (select private.has_permission('customers.edit')));
create policy "own addresses or customers.edit delete" on public.addresses
  for delete to authenticated
  using (profile_id = (select auth.uid()) or (select private.has_permission('customers.edit')));

insert into public.customer_groups (name, description, is_default, default_discount_percent) values
  ('Retail',    'Default group for all shoppers', true,  0),
  ('Wholesale', 'Trade accounts',                 false, 10),
  ('VIP',       'High-value customers',           false, 5);

select private.ensure_updated_at_triggers();
select private.harden_grants();
