-- =============================================================================
-- Catalog & inventory
-- =============================================================================

create table public.categories (
  id          uuid primary key default gen_random_uuid(),
  parent_id   uuid references public.categories (id) on delete set null,
  name        text not null check (length(name) between 1 and 120),
  slug        text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description text not null default '',
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (parent_id is distinct from id)
);
create index categories_parent_id_idx on public.categories (parent_id);
create index categories_active_sort_idx on public.categories (is_active, sort_order);

create table public.products (
  id              uuid primary key default gen_random_uuid(),
  slug            text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title           text not null check (length(title) between 1 and 250),
  description     text not null default '',
  brand           text,
  status          public.product_status not null default 'draft',
  publish_at      timestamptz, -- scheduled publish (draft -> active by pg_cron)
  seo_title       text check (length(seo_title) <= 70),
  seo_description text check (length(seo_description) <= 320),
  -- Denormalised from variants (trigger below) so listings can filter/sort by
  -- price without aggregating variants per request.
  price_min_cents integer,
  price_max_cents integer,
  search_vector   tsvector generated always as (
    setweight(to_tsvector('english'::regconfig, coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english'::regconfig, coalesce(brand, '')), 'B') ||
    setweight(to_tsvector('english'::regconfig, coalesce(description, '')), 'C')
  ) stored,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index products_search_vector_idx on public.products using gin (search_vector);
create index products_title_trgm_idx on public.products using gin (title extensions.gin_trgm_ops);
create index products_status_created_idx on public.products (status, created_at desc, id desc);
create index products_status_price_idx on public.products (status, price_min_cents, id);
create index products_brand_idx on public.products (brand) where brand is not null;
create index products_publish_at_idx on public.products (publish_at) where status = 'draft' and publish_at is not null;

create table public.product_categories (
  product_id  uuid not null references public.products (id) on delete cascade,
  category_id uuid not null references public.categories (id) on delete cascade,
  sort_order  integer not null default 0,
  primary key (product_id, category_id)
);
create index product_categories_category_idx on public.product_categories (category_id, sort_order, product_id);

create table public.product_variants (
  id               uuid primary key default gen_random_uuid(),
  product_id       uuid not null references public.products (id) on delete cascade,
  sku              text not null unique check (length(sku) between 1 and 64),
  title            text not null default '',
  options          jsonb not null default '{}'::jsonb check (jsonb_typeof(options) = 'object'),
  price_cents      integer not null check (price_cents >= 0),
  compare_at_cents integer check (compare_at_cents >= 0),
  weight_g         integer not null default 0 check (weight_g >= 0),
  is_active        boolean not null default true,
  sort_order       integer not null default 0,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index product_variants_product_id_idx on public.product_variants (product_id, sort_order);
create index product_variants_options_idx on public.product_variants using gin (options jsonb_path_ops);

create table public.product_images (
  id           uuid primary key default gen_random_uuid(),
  product_id   uuid not null references public.products (id) on delete cascade,
  storage_path text not null,
  alt          text not null default '',
  width        integer check (width > 0),
  height       integer check (height > 0),
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index product_images_product_idx on public.product_images (product_id, sort_order);

-- Maintain products.price_min/max_cents from active variants.
create or replace function private.refresh_product_price_range()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if tg_op = 'DELETE' then
    v_ids := array[old.product_id];
  elsif tg_op = 'UPDATE' and new.product_id is distinct from old.product_id then
    v_ids := array[old.product_id, new.product_id];
  else
    v_ids := array[new.product_id];
  end if;

  update public.products p
     set price_min_cents = agg.min_price, price_max_cents = agg.max_price
    from (
      select pid,
             (select min(v.price_cents) from public.product_variants v where v.product_id = pid and v.is_active) as min_price,
             (select max(v.price_cents) from public.product_variants v where v.product_id = pid and v.is_active) as max_price
      from unnest(v_ids) as pid
    ) agg
   where p.id = agg.pid
     and (p.price_min_cents is distinct from agg.min_price or p.price_max_cents is distinct from agg.max_price);
  return null;
end;
$$;
revoke all on function private.refresh_product_price_range() from public;

create trigger refresh_product_price_range
  after insert or delete or update of price_cents, is_active, product_id on public.product_variants
  for each row execute function private.refresh_product_price_range();

-- Is a product visible to shoppers? Used by child-table policies instead of a
-- join inside the policy (keeps policies cheap and avoids RLS recursion).
create or replace function private.product_is_public(p_product_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.products p where p.id = p_product_id and p.status = 'active');
$$;
revoke all on function private.product_is_public(uuid) from public;
grant execute on function private.product_is_public(uuid) to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Inventory
-- -----------------------------------------------------------------------------
create table public.inventory_locations (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique check (code ~ '^[A-Z0-9_-]{1,20}$'),
  name       text not null,
  address    jsonb not null default '{}'::jsonb,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.inventory_levels (
  variant_id  uuid not null references public.product_variants (id) on delete cascade,
  location_id uuid not null references public.inventory_locations (id) on delete restrict,
  on_hand     integer not null default 0,
  reserved    integer not null default 0,
  updated_at  timestamptz not null default now(),
  primary key (variant_id, location_id),
  constraint inventory_levels_on_hand_nonneg check (on_hand >= 0),
  constraint inventory_levels_reserved_nonneg check (reserved >= 0),
  -- Last line of defence against overselling: you can never reserve stock you don't have.
  constraint inventory_levels_reserved_lte_on_hand check (reserved <= on_hand)
);
create index inventory_levels_location_idx on public.inventory_levels (location_id);
-- Low-stock scans (admin dashboard / alerts).
create index inventory_levels_available_idx on public.inventory_levels ((on_hand - reserved), variant_id);

-- Stock history: every manual adjustment / receipt / correction, with a reason.
create table public.inventory_adjustments (
  id          uuid primary key default gen_random_uuid(),
  variant_id  uuid not null references public.product_variants (id) on delete cascade,
  location_id uuid not null references public.inventory_locations (id) on delete restrict,
  delta       integer not null check (delta <> 0),
  reason      text not null check (length(reason) between 1 and 500),
  reason_code text not null default 'correction'
              check (reason_code in ('received', 'correction', 'damaged', 'lost', 'returned', 'transfer', 'import')),
  actor_id    uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index inventory_adjustments_variant_idx on public.inventory_adjustments (variant_id, created_at desc);
create index inventory_adjustments_location_idx on public.inventory_adjustments (location_id);
create index inventory_adjustments_actor_idx on public.inventory_adjustments (actor_id);

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
alter table public.categories            enable row level security;
alter table public.products              enable row level security;
alter table public.product_categories    enable row level security;
alter table public.product_variants      enable row level security;
alter table public.product_images        enable row level security;
alter table public.inventory_locations   enable row level security;
alter table public.inventory_levels      enable row level security;
alter table public.inventory_adjustments enable row level security;

create policy "public reads active categories" on public.categories
  for select to anon, authenticated
  using (is_active or (select private.has_permission('catalog.read')));
create policy "catalog.write writes categories (insert)" on public.categories
  for insert to authenticated with check ((select private.has_permission('catalog.write')));
create policy "catalog.write writes categories (update)" on public.categories
  for update to authenticated using ((select private.has_permission('catalog.write'))) with check ((select private.has_permission('catalog.write')));
create policy "catalog.write writes categories (delete)" on public.categories
  for delete to authenticated using ((select private.has_permission('catalog.write')));

create policy "public reads active products" on public.products
  for select to anon, authenticated
  using (status = 'active' or (select private.has_permission('catalog.read')));
create policy "catalog.write inserts products" on public.products
  for insert to authenticated
  with check ((select private.has_permission('catalog.write'))
              and (status = 'draft' or (select private.has_permission('catalog.publish'))));
create policy "catalog.write updates products" on public.products
  for update to authenticated
  using ((select private.has_permission('catalog.write')))
  with check ((select private.has_permission('catalog.write')));
create policy "catalog.write deletes products" on public.products
  for delete to authenticated
  using ((select private.has_permission('catalog.write')));

create policy "public reads categories of active products" on public.product_categories
  for select to anon, authenticated
  using (private.product_is_public(product_id) or (select private.has_permission('catalog.read')));
create policy "catalog.write writes product categories (insert)" on public.product_categories
  for insert to authenticated with check ((select private.has_permission('catalog.write')));
create policy "catalog.write writes product categories (update)" on public.product_categories
  for update to authenticated using ((select private.has_permission('catalog.write'))) with check ((select private.has_permission('catalog.write')));
create policy "catalog.write writes product categories (delete)" on public.product_categories
  for delete to authenticated using ((select private.has_permission('catalog.write')));

create policy "public reads active variants" on public.product_variants
  for select to anon, authenticated
  using ((is_active and private.product_is_public(product_id)) or (select private.has_permission('catalog.read')));
create policy "catalog.write writes variants (insert)" on public.product_variants
  for insert to authenticated with check ((select private.has_permission('catalog.write')));
create policy "catalog.write writes variants (update)" on public.product_variants
  for update to authenticated using ((select private.has_permission('catalog.write'))) with check ((select private.has_permission('catalog.write')));
create policy "catalog.write writes variants (delete)" on public.product_variants
  for delete to authenticated using ((select private.has_permission('catalog.write')));

create policy "public reads images of active products" on public.product_images
  for select to anon, authenticated
  using (private.product_is_public(product_id) or (select private.has_permission('catalog.read')));
create policy "catalog.write writes images (insert)" on public.product_images
  for insert to authenticated with check ((select private.has_permission('catalog.write')));
create policy "catalog.write writes images (update)" on public.product_images
  for update to authenticated using ((select private.has_permission('catalog.write'))) with check ((select private.has_permission('catalog.write')));
create policy "catalog.write writes images (delete)" on public.product_images
  for delete to authenticated using ((select private.has_permission('catalog.write')));

-- Raw stock numbers are staff-only; shoppers get availability through RPCs.
create policy "inventory.read reads locations" on public.inventory_locations
  for select to authenticated using ((select private.has_permission('inventory.read')));
create policy "inventory.adjust writes locations (insert)" on public.inventory_locations
  for insert to authenticated with check ((select private.has_permission('inventory.adjust')));
create policy "inventory.adjust writes locations (update)" on public.inventory_locations
  for update to authenticated using ((select private.has_permission('inventory.adjust'))) with check ((select private.has_permission('inventory.adjust')));
create policy "inventory.adjust writes locations (delete)" on public.inventory_locations
  for delete to authenticated using ((select private.has_permission('inventory.adjust')));

create policy "inventory.read reads levels" on public.inventory_levels
  for select to authenticated using ((select private.has_permission('inventory.read')));
create policy "inventory.adjust writes levels (insert)" on public.inventory_levels
  for insert to authenticated with check ((select private.has_permission('inventory.adjust')));
create policy "inventory.adjust writes levels (update)" on public.inventory_levels
  for update to authenticated using ((select private.has_permission('inventory.adjust'))) with check ((select private.has_permission('inventory.adjust')));
create policy "inventory.adjust writes levels (delete)" on public.inventory_levels
  for delete to authenticated using ((select private.has_permission('inventory.adjust')));

create policy "inventory.read reads adjustments" on public.inventory_adjustments
  for select to authenticated using ((select private.has_permission('inventory.read')));
create policy "inventory.adjust inserts adjustments" on public.inventory_adjustments
  for insert to authenticated
  with check ((select private.has_permission('inventory.adjust')) and actor_id = (select auth.uid()));

select private.ensure_updated_at_triggers();
select private.harden_grants();
