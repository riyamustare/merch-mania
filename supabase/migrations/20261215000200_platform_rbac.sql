-- =============================================================================
-- Platform: staff RBAC, store settings, auth settings, feature flags.
-- =============================================================================

-- Catalogue of every valid permission string. role_permissions references it so
-- a typo can never silently grant nothing (or something unintended).
create table public.permissions (
  key         text primary key check (key ~ '^[a-z_]+\.[a-z_]+$'),
  description text not null default ''
);

create table public.staff_roles (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  description text not null default '',
  is_system   boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table public.role_permissions (
  role_id    uuid not null references public.staff_roles (id) on delete cascade,
  permission text not null references public.permissions (key) on update cascade on delete cascade,
  primary key (role_id, permission)
);
create index role_permissions_permission_idx on public.role_permissions (permission);

create table public.staff_members (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  role_id       uuid not null references public.staff_roles (id) on delete restrict,
  is_active     boolean not null default true,
  last_login_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index staff_members_role_id_idx on public.staff_members (role_id);

-- -----------------------------------------------------------------------------
-- Authorisation helpers. security definer so they can read staff_members
-- regardless of the caller's RLS; they only ever answer about the caller.
-- -----------------------------------------------------------------------------

-- Active staff member who passed MFA. Re-reads staff_members on every statement
-- so deactivating someone takes effect immediately, not at JWT expiry.
create or replace function private.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_aal2()
     and exists (
       select 1 from public.staff_members s
       where s.user_id = (select auth.uid()) and s.is_active
     );
$$;

-- The permission must be present in the JWT claim (added by the access-token
-- hook) AND the member must still be active AND the session must be aal2.
create or replace function private.has_permission(p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_permission = any (private.jwt_permissions())
     and private.is_staff();
$$;

revoke all on function private.is_staff() from public;
revoke all on function private.has_permission(text) from public;
grant execute on function private.is_staff() to anon, authenticated, service_role;
grant execute on function private.has_permission(text) to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Singleton settings rows
-- -----------------------------------------------------------------------------
create table public.store_settings (
  id                         boolean primary key default true check (id),
  store_name                 text not null default 'My Store',
  currency                   char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  tax_mode                   text not null default 'exclusive' check (tax_mode in ('exclusive', 'inclusive')),
  tax_rate_bps               integer not null default 0 check (tax_rate_bps between 0 and 10000),
  maintenance_mode           boolean not null default false,
  order_number_prefix        text not null default 'ORD-' check (length(order_number_prefix) <= 10),
  low_stock_threshold        integer not null default 5 check (low_stock_threshold >= 0),
  reservation_ttl_minutes    integer not null default 15 check (reservation_ttl_minutes between 1 and 1440),
  admin_idle_timeout_minutes integer not null default 30 check (admin_idle_timeout_minutes between 5 and 480),
  support_email              text,
  updated_by                 uuid references auth.users (id) on delete set null,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now()
);
create index store_settings_updated_by_idx on public.store_settings (updated_by);

create table public.auth_settings (
  id                         boolean primary key default true check (id),
  email_enabled              boolean not null default true,
  phone_enabled              boolean not null default true,
  -- "Grace mode": the method stays usable for existing users, closed to new signups.
  email_signup_enabled       boolean not null default true,
  phone_signup_enabled       boolean not null default true,
  require_email_verification boolean not null default true,
  require_phone_verification boolean not null default true,
  signup_enabled             boolean not null default true,
  -- Email domains allowed to sign up through staff SSO providers (google/azure).
  -- The storefront and admin share one Supabase project, so without this any
  -- shopper could create an account through the staff SSO provider.
  staff_sso_domains          text[] not null default '{}',
  updated_by                 uuid references auth.users (id) on delete set null,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  constraint auth_settings_one_method_enabled check (email_enabled or phone_enabled),
  constraint auth_settings_email_signup_requires_method check (not email_signup_enabled or email_enabled),
  constraint auth_settings_phone_signup_requires_method check (not phone_signup_enabled or phone_enabled)
);
create index auth_settings_updated_by_idx on public.auth_settings (updated_by);

create table public.feature_flags (
  key         text primary key check (key ~ '^[a-z0-9_.-]+$'),
  description text not null default '',
  enabled     boolean not null default false,
  rollout     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
alter table public.permissions      enable row level security;
alter table public.staff_roles      enable row level security;
alter table public.role_permissions enable row level security;
alter table public.staff_members    enable row level security;
alter table public.store_settings   enable row level security;
alter table public.auth_settings    enable row level security;
alter table public.feature_flags    enable row level security;

create policy "staff read permissions" on public.permissions
  for select to authenticated using ((select private.is_staff()));

create policy "staff read roles" on public.staff_roles
  for select to authenticated using ((select private.is_staff()));
create policy "staff.manage writes roles (insert)" on public.staff_roles
  for insert to authenticated with check ((select private.has_permission('staff.manage')));
create policy "staff.manage writes roles (update)" on public.staff_roles
  for update to authenticated using ((select private.has_permission('staff.manage'))) with check ((select private.has_permission('staff.manage')));
create policy "staff.manage writes roles (delete)" on public.staff_roles
  for delete to authenticated using ((select private.has_permission('staff.manage')));

create policy "staff read role permissions" on public.role_permissions
  for select to authenticated using ((select private.is_staff()));
create policy "staff.manage writes role permissions (insert)" on public.role_permissions
  for insert to authenticated with check ((select private.has_permission('staff.manage')));
create policy "staff.manage writes role permissions (update)" on public.role_permissions
  for update to authenticated using ((select private.has_permission('staff.manage'))) with check ((select private.has_permission('staff.manage')));
create policy "staff.manage writes role permissions (delete)" on public.role_permissions
  for delete to authenticated using ((select private.has_permission('staff.manage')));

create policy "own staff row or staff.read" on public.staff_members
  for select to authenticated
  using (user_id = (select auth.uid()) or (select private.has_permission('staff.read')));
create policy "staff.manage writes staff (insert)" on public.staff_members
  for insert to authenticated with check ((select private.has_permission('staff.manage')));
create policy "staff.manage writes staff (update)" on public.staff_members
  for update to authenticated using ((select private.has_permission('staff.manage'))) with check ((select private.has_permission('staff.manage')));
create policy "staff.manage writes staff (delete)" on public.staff_members
  for delete to authenticated using ((select private.has_permission('staff.manage')));

-- Store, auth settings and flags are non-secret and needed by the storefront.
create policy "anyone reads store settings" on public.store_settings
  for select to anon, authenticated using (true);
create policy "settings.store updates store settings" on public.store_settings
  for update to authenticated
  using ((select private.has_permission('settings.store')))
  with check ((select private.has_permission('settings.store')));

create policy "anyone reads auth settings" on public.auth_settings
  for select to anon, authenticated using (true);
create policy "settings.auth updates auth settings" on public.auth_settings
  for update to authenticated
  using ((select private.has_permission('settings.auth')))
  with check ((select private.has_permission('settings.auth')));

create policy "anyone reads feature flags" on public.feature_flags
  for select to anon, authenticated using (true);
create policy "flags.manage writes feature flags (insert)" on public.feature_flags
  for insert to authenticated with check ((select private.has_permission('flags.manage')));
create policy "flags.manage writes feature flags (update)" on public.feature_flags
  for update to authenticated using ((select private.has_permission('flags.manage'))) with check ((select private.has_permission('flags.manage')));
create policy "flags.manage writes feature flags (delete)" on public.feature_flags
  for delete to authenticated using ((select private.has_permission('flags.manage')));

-- -----------------------------------------------------------------------------
-- Reference data the apps depend on (not dev seed data)
-- -----------------------------------------------------------------------------
insert into public.store_settings (id) values (true);
insert into public.auth_settings (id) values (true);

insert into public.permissions (key, description) values
  ('catalog.read',            'View products, categories and variants (incl. drafts)'),
  ('catalog.write',           'Create and edit products, variants, images and categories'),
  ('catalog.publish',         'Publish, schedule and archive products'),
  ('inventory.read',          'View stock levels, reservations and history'),
  ('inventory.adjust',        'Adjust stock levels'),
  ('orders.read',             'View orders'),
  ('orders.edit',             'Edit orders before fulfilment, add notes'),
  ('orders.create',           'Create manual/phone orders'),
  ('orders.fulfil',           'Change fulfilment status, print packing slips'),
  ('orders.cancel',           'Cancel orders'),
  ('orders.refund',           'Issue refunds'),
  ('customers.read',          'View customers'),
  ('customers.edit',          'Edit customer profile, tags, notes, group'),
  ('customers.edit_delivery', 'Edit account-level delivery settings'),
  ('customers.block',         'Block/unblock accounts and force logout'),
  ('customers.impersonate',   'Read-only "view as customer"'),
  ('customers.gdpr',          'Export and erase customer data'),
  ('discounts.read',          'View discounts'),
  ('discounts.write',         'Create and edit discounts'),
  ('returns.read',            'View returns'),
  ('returns.manage',          'Approve, receive and resolve returns'),
  ('delivery.read',           'View delivery configuration'),
  ('delivery.manage',         'Manage delivery methods, zones, slots, pickup points, group settings'),
  ('reports.read',            'View dashboard and reports'),
  ('settings.read',           'View settings'),
  ('settings.store',          'Edit store settings and maintenance mode'),
  ('settings.auth',           'Edit shopper authentication settings'),
  ('settings.payments',       'Enable/disable payment providers'),
  ('settings.notifications',  'Edit notification templates'),
  ('staff.read',              'View staff members'),
  ('staff.manage',            'Invite staff, assign roles, edit role permissions'),
  ('audit.read',              'View the audit log'),
  ('jobs.read',               'View background jobs'),
  ('jobs.manage',             'Retry/cancel background jobs, run imports/exports'),
  ('content.write',           'Edit banners, homepage sections and pages'),
  ('flags.manage',            'Toggle feature flags');

insert into public.staff_roles (name, description, is_system) values
  ('Owner',             'Full access',                                   true),
  ('Admin',             'Everything except owner-only security settings', true),
  ('Catalog manager',   'Products, inventory and content',               true),
  ('Order manager',     'Orders, refunds and fulfilment',                true),
  ('Support agent',     'Customer support',                              true),
  ('Warehouse',         'Fulfilment and stock',                          true),
  ('Read-only analyst', 'Read-only access to reports and data',          true);

-- Owner: everything.
insert into public.role_permissions (role_id, permission)
select r.id, p.key from public.staff_roles r cross join public.permissions p where r.name = 'Owner';

-- Admin: everything except owner-only permissions.
insert into public.role_permissions (role_id, permission)
select r.id, p.key from public.staff_roles r cross join public.permissions p
where r.name = 'Admin'
  and p.key not in ('staff.manage', 'settings.auth', 'settings.payments', 'customers.gdpr');

insert into public.role_permissions (role_id, permission)
select r.id, x.perm
from public.staff_roles r
join (values
  ('Catalog manager', array['catalog.read','catalog.write','catalog.publish','inventory.read','inventory.adjust',
                            'discounts.read','content.write','jobs.read','delivery.read']),
  ('Order manager',   array['orders.read','orders.edit','orders.create','orders.fulfil','orders.cancel','orders.refund',
                            'customers.read','customers.edit_delivery','inventory.read','returns.read','returns.manage',
                            'delivery.read','catalog.read','discounts.read']),
  ('Support agent',   array['orders.read','orders.edit','customers.read','customers.edit','customers.impersonate',
                            'returns.read','returns.manage','catalog.read','delivery.read','discounts.read']),
  ('Warehouse',       array['orders.read','orders.fulfil','inventory.read','inventory.adjust','catalog.read',
                            'returns.read','delivery.read']),
  ('Read-only analyst', array['reports.read','orders.read','catalog.read','inventory.read','customers.read',
                              'discounts.read','returns.read','delivery.read','settings.read'])
) as v(role_name, perms) on v.role_name = r.name
cross join lateral unnest(v.perms) as x(perm);

select private.ensure_updated_at_triggers();
select private.harden_grants();
