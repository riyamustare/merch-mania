-- =============================================================================
-- Phase 3: catalog read API for the storefront, search, live availability,
-- cache revalidation queue, scheduled publishing, product image storage.
--
-- Shopper reads go through security definer functions that only ever return
-- active products (explicit `status = 'active'` filters), so the storefront's
-- anon key can't see drafts whatever filters it passes.
-- =============================================================================

create extension if not exists pg_net with schema extensions;

-- -----------------------------------------------------------------------------
-- Product-level stock flag (for "in stock only" filters and listing badges).
-- Maintained by triggers; only rows whose flag flips are written, so order
-- placement doesn't contend on it.
-- -----------------------------------------------------------------------------
create table public.product_stock (
  product_id uuid primary key references public.products (id) on delete cascade,
  in_stock   boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.product_stock enable row level security;
create policy "public reads stock flag of active products" on public.product_stock
  for select to anon, authenticated
  using (private.product_is_public(product_id) or (select private.has_permission('catalog.read')));

-- -----------------------------------------------------------------------------
-- Cache revalidation queue (drained by the revalidate-worker edge function).
-- Tag vocabulary (mirrored in packages/core/src/cache-tags.ts):
--   catalog          every catalog cache entry (bulk flush)
--   product:<id>     product page + anything showing that product
--   category:<id>    category listing + header
--   categories       category navigation
--   home, search, content
-- -----------------------------------------------------------------------------
select pgmq.create('storefront_revalidate');

create or replace function private.enqueue_revalidation(p_tags text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_tags is null or cardinality(p_tags) = 0 then
    return;
  end if;
  perform pgmq.send(
    'storefront_revalidate',
    jsonb_build_object('tags', to_jsonb(p_tags), 'request_id', private.request_header('x-request-id'))
  );
end;
$$;
revoke all on function private.enqueue_revalidation(text[]) from public;

-- Tags for a set of products: the products, their categories (with ancestors),
-- and the listings that may show them. Large sets flush the whole catalog.
create or replace function private.product_revalidation_tags(p_product_ids uuid[])
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_product_ids is null or cardinality(p_product_ids) = 0 then '{}'::text[]
    when cardinality(p_product_ids) > 200 then array['catalog']
    else (
      with recursive cats as (
        select pc.category_id as id from public.product_categories pc where pc.product_id = any (p_product_ids)
        union
        select c.parent_id from public.categories c join cats on c.id = cats.id where c.parent_id is not null
      )
      select array['home', 'search']
        || array(select 'product:' || pid from unnest(p_product_ids) pid)
        || array(select 'category:' || id from cats)
    )
  end;
$$;
revoke all on function private.product_revalidation_tags(uuid[]) from public;

-- One statement-level trigger function for every catalog table. Transition
-- tables give us all affected rows at once, so a 5,000-row bulk update sends a
-- single queue message instead of 5,000.
create or replace function private.revalidate_on_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind text := tg_argv[0];
  v_rows jsonb;
  v_count bigint;
  v_tags text[];
begin
  if tg_op = 'INSERT' then
    select count(*), jsonb_agg(to_jsonb(r)) into v_count, v_rows from (select * from new_rows limit 201) r;
  elsif tg_op = 'DELETE' then
    select count(*), jsonb_agg(to_jsonb(r)) into v_count, v_rows from (select * from old_rows limit 201) r;
  else
    select count(*), jsonb_agg(r.x) into v_count, v_rows
      from (select to_jsonb(n) as x from (select * from new_rows limit 201) n
            union all
            select to_jsonb(o) from (select * from old_rows limit 201) o) r;
  end if;
  if coalesce(v_count, 0) = 0 then
    return null;
  end if;
  if v_count > 200 then
    perform private.enqueue_revalidation(array['catalog']);
    return null;
  end if;

  v_tags := case v_kind
    -- Drafts never reached the storefront: only rows that were or are active matter.
    when 'product' then private.product_revalidation_tags(array(
      select distinct (e ->> 'id')::uuid from jsonb_array_elements(v_rows) e where e ->> 'status' = 'active'))
    when 'product_child' then private.product_revalidation_tags(array(
      select distinct (e ->> 'product_id')::uuid from jsonb_array_elements(v_rows) e))
    when 'product_category' then
      private.product_revalidation_tags(array(select distinct (e ->> 'product_id')::uuid from jsonb_array_elements(v_rows) e))
      || array(select distinct 'category:' || (e ->> 'category_id') from jsonb_array_elements(v_rows) e)
    when 'category' then array['categories', 'home']
      || array(select distinct 'category:' || (e ->> 'id') from jsonb_array_elements(v_rows) e)
    when 'content' then array['content', 'home']
    else array['catalog']
  end;
  perform private.enqueue_revalidation(v_tags);
  return null;
end;
$$;
revoke all on function private.revalidate_on_change() from public;

do $$
declare
  t record;
  op text;
begin
  for t in
    select * from (values
      ('products', 'product'),
      ('product_variants', 'product_child'),
      ('product_images', 'product_child'),
      ('product_categories', 'product_category'),
      ('categories', 'category'),
      ('content_blocks', 'content')
    ) v(tbl, kind)
  loop
    foreach op in array array['insert', 'update', 'delete'] loop
      execute format(
        'create trigger revalidate_%2$s after %2$s on public.%1$I referencing %3$s for each statement execute function private.revalidate_on_change(%4$L)',
        t.tbl, op,
        case op when 'insert' then 'new table as new_rows'
                when 'delete' then 'old table as old_rows'
                else 'old table as old_rows new table as new_rows' end,
        t.kind);
    end loop;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- product_stock maintenance
-- -----------------------------------------------------------------------------
create or replace function private.refresh_product_stock(p_product_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_changed uuid[];
begin
  with calc as (
    select p.id,
           exists (
             select 1
               from public.product_variants v
               join public.inventory_levels il on il.variant_id = v.id
               join public.inventory_locations l on l.id = il.location_id and l.is_active
              where v.product_id = p.id and v.is_active and il.on_hand - il.reserved > 0
           ) as in_stock
      from public.products p
     where p.id = any (p_product_ids)
  ), up as (
    insert into public.product_stock as s (product_id, in_stock)
    select id, in_stock from calc
    on conflict (product_id) do update
      set in_stock = excluded.in_stock, updated_at = now()
      where s.in_stock is distinct from excluded.in_stock
    returning s.product_id
  )
  select array_agg(product_id) into v_changed from up;

  if v_changed is not null then
    perform private.enqueue_revalidation(private.product_revalidation_tags(v_changed));
  end if;
end;
$$;
revoke all on function private.refresh_product_stock(uuid[]) from public;

create or replace function private.stock_on_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if tg_table_name = 'inventory_levels' then
    if tg_op = 'DELETE' then
      select array_agg(distinct v.product_id) into v_ids from old_rows r join public.product_variants v on v.id = r.variant_id;
    else
      select array_agg(distinct v.product_id) into v_ids from new_rows r join public.product_variants v on v.id = r.variant_id;
    end if;
  else -- product_variants
    if tg_op = 'DELETE' then
      select array_agg(distinct product_id) into v_ids from old_rows;
    else
      select array_agg(distinct product_id) into v_ids from new_rows;
    end if;
  end if;
  if v_ids is not null then
    perform private.refresh_product_stock(v_ids);
  end if;
  return null;
end;
$$;
revoke all on function private.stock_on_change() from public;

create trigger stock_on_insert after insert on public.inventory_levels
  referencing new table as new_rows for each statement execute function private.stock_on_change();
create trigger stock_on_update after update on public.inventory_levels
  referencing new table as new_rows for each statement execute function private.stock_on_change();
create trigger stock_on_delete after delete on public.inventory_levels
  referencing old table as old_rows for each statement execute function private.stock_on_change();
create trigger stock_on_insert after insert on public.product_variants
  referencing new table as new_rows for each statement execute function private.stock_on_change();
create trigger stock_on_update after update on public.product_variants
  referencing new table as new_rows for each statement execute function private.stock_on_change();
-- Variant deletes cascade to inventory_levels, whose delete trigger refreshes the product.

-- -----------------------------------------------------------------------------
-- Storefront read API
-- -----------------------------------------------------------------------------

-- Category listing and search share one function: search is a listing with a query.
--   p_options: {"size": ["S", "M"], "color": ["Black"]}: every key must be
--   matched by some active variant, any of the listed values.
create or replace function public.catalog_products(
  p_category_slug text default null,
  p_query text default null,
  p_brands text[] default null,
  p_options jsonb default null,
  p_price_min integer default null,
  p_price_max integer default null,
  p_in_stock boolean default false,
  p_sort text default 'newest',
  p_limit integer default 24,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
-- Each call's filters differ a lot; a cached generic plan would ignore the
-- NULL short-circuits and the right indexes.
set plan_cache_mode = 'force_custom_plan'
set pg_trgm.word_similarity_threshold = '0.5'
as $$
declare
  v_cats uuid[];
  v_q text := nullif(left(btrim(coalesce(p_query, '')), 100), '');
  v_tsq tsquery;
  v_fuzzy boolean := false;
  v_limit integer := least(greatest(coalesce(p_limit, 24), 1), 48);
  v_offset integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
  v_sort text := coalesce(p_sort, 'newest');
  v_total bigint;
  v_items jsonb;
begin
  if v_sort not in ('newest', 'price_asc', 'price_desc', 'title', 'relevance') then
    raise exception 'invalid sort %', v_sort using errcode = '22023';
  end if;
  if p_options is not null and jsonb_typeof(p_options) <> 'object' then
    raise exception 'p_options must be an object' using errcode = '22023';
  end if;

  if p_category_slug is not null then
    with recursive d as (
      select c.id from public.categories c where c.slug = p_category_slug and c.is_active
      union
      select c.id from public.categories c join d on c.parent_id = d.id where c.is_active
    )
    select array_agg(id) into v_cats from d;
    if v_cats is null then
      return null; -- unknown or inactive category
    end if;
  end if;

  if v_q is not null then
    v_tsq := websearch_to_tsquery('english', v_q);
    -- Typo tolerance: fall back to trigram matching only when full-text search
    -- finds nothing at all, so a correct query isn't diluted by fuzzy matches.
    v_fuzzy := numnode(v_tsq) = 0 or not exists (
      select 1 from public.products p where p.status = 'active' and p.search_vector @@ v_tsq);
  elsif v_sort = 'relevance' then
    v_sort := 'newest';
  end if;

  with hits as materialized (
    select p.id, p.title, p.created_at, p.price_min_cents, p.price_max_cents,
           case when v_q is null then 0
                else ts_rank_cd(p.search_vector, v_tsq) + extensions.word_similarity(v_q, p.title) end as rank
      from public.products p
     where p.status = 'active'
       and (v_cats is null or p.id in (
             select pc.product_id from public.product_categories pc where pc.category_id = any (v_cats)))
       and (v_q is null
            or (not v_fuzzy and p.search_vector @@ v_tsq)
            or (v_fuzzy and v_q operator(extensions.<%) p.title))
       and (p_brands is null or cardinality(p_brands) = 0 or p.brand = any (p_brands))
       and (p_price_min is null or p.price_max_cents >= p_price_min)
       and (p_price_max is null or p.price_min_cents <= p_price_max)
       and (not coalesce(p_in_stock, false) or exists (
             select 1 from public.product_stock s where s.product_id = p.id and s.in_stock))
       and (p_options is null or not exists (
             select 1 from jsonb_each(p_options) f
              where not exists (
                select 1 from public.product_variants v
                 where v.product_id = p.id and v.is_active
                   and v.options ->> f.key in (select jsonb_array_elements_text(f.value)))))
  ), page as (
    select h.id, row_number() over (order by
             case when v_sort = 'price_asc' then h.price_min_cents end asc nulls last,
             case when v_sort = 'price_desc' then h.price_max_cents end desc nulls last,
             case when v_sort = 'relevance' then h.rank end desc,
             case when v_sort = 'title' then h.title end asc,
             h.created_at desc, h.id desc) as ord
      from hits h
     order by ord
     limit v_limit offset v_offset
  )
  select (select count(*) from hits),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id,
           'slug', p.slug,
           'title', p.title,
           'brand', p.brand,
           'price_min_cents', p.price_min_cents,
           'price_max_cents', p.price_max_cents,
           'compare_at_cents', sale.compare_at_cents,
           'in_stock', coalesce(s.in_stock, false),
           'image', img.image
         ) order by page.ord) filter (where p.id is not null), '[]'::jsonb)
    into v_total, v_items
    from page
    join public.products p on p.id = page.id
    left join public.product_stock s on s.product_id = p.id
    left join lateral (
      select max(v.compare_at_cents) as compare_at_cents
        from public.product_variants v
       where v.product_id = p.id and v.is_active and v.compare_at_cents > v.price_cents
    ) sale on true
    left join lateral (
      select jsonb_build_object('path', i.storage_path, 'alt', i.alt, 'width', i.width, 'height', i.height) as image
        from public.product_images i
       where i.product_id = p.id
       order by i.sort_order, i.id
       limit 1
    ) img on true;

  return jsonb_build_object('total', v_total, 'items', v_items, 'limit', v_limit, 'offset', v_offset, 'fuzzy', v_fuzzy);
end;
$$;
revoke all on function public.catalog_products(text, text, text[], jsonb, integer, integer, boolean, text, integer, integer) from public;
grant execute on function public.catalog_products(text, text, text[], jsonb, integer, integer, boolean, text, integer, integer) to anon, authenticated;

-- Filter options for a category page: brands, variant option values, price range.
create or replace function public.catalog_facets(p_category_slug text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with recursive d as (
    select c.id from public.categories c where c.slug = p_category_slug and c.is_active
    union
    select c.id from public.categories c join d on c.parent_id = d.id where c.is_active
  ), prods as (
    select distinct p.id, p.brand, p.price_min_cents, p.price_max_cents
      from public.products p
      join public.product_categories pc on pc.product_id = p.id
     where p.status = 'active' and pc.category_id in (select id from d)
  ), opts as (
    select o.key, o.value, count(distinct v.product_id) as n
      from public.product_variants v
      join prods on prods.id = v.product_id
      cross join lateral jsonb_each_text(v.options) o
     where v.is_active
     group by o.key, o.value
  )
  select case when not exists (select 1 from d) then null else jsonb_build_object(
    'brands', coalesce((select jsonb_agg(jsonb_build_object('value', brand, 'count', n) order by brand)
                          from (select brand, count(*) as n from prods where brand is not null group by brand) b), '[]'::jsonb),
    'options', coalesce((select jsonb_object_agg(key, vals)
                           from (select key, jsonb_agg(jsonb_build_object('value', value, 'count', n) order by value) as vals
                                   from opts group by key) k), '{}'::jsonb),
    'price_min_cents', (select min(price_min_cents) from prods),
    'price_max_cents', (select max(price_max_cents) from prods)
  ) end;
$$;
revoke all on function public.catalog_facets(text) from public;
grant execute on function public.catalog_facets(text) to anon, authenticated;

-- Product page content (cached by the storefront; price/stock are re-read live
-- through product_availability).
create or replace function public.catalog_product(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id,
    'slug', p.slug,
    'title', p.title,
    'description', p.description,
    'brand', p.brand,
    'seo_title', p.seo_title,
    'seo_description', p.seo_description,
    'price_min_cents', p.price_min_cents,
    'price_max_cents', p.price_max_cents,
    'in_stock', coalesce((select s.in_stock from public.product_stock s where s.product_id = p.id), false),
    'updated_at', p.updated_at,
    'variants', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', v.id, 'sku', v.sku, 'title', v.title, 'options', v.options,
               'price_cents', v.price_cents, 'compare_at_cents', v.compare_at_cents)
             order by v.sort_order, v.id)
        from public.product_variants v
       where v.product_id = p.id and v.is_active), '[]'::jsonb),
    'images', coalesce((
      select jsonb_agg(jsonb_build_object('path', i.storage_path, 'alt', i.alt, 'width', i.width, 'height', i.height)
             order by i.sort_order, i.id)
        from public.product_images i
       where i.product_id = p.id), '[]'::jsonb),
    -- Breadcrumb: the deepest active category, root first.
    'breadcrumbs', coalesce((
      with recursive leaf as (
        select c.id, c.parent_id, c.name, c.slug, 0 as depth
          from public.product_categories pc
          join public.categories c on c.id = pc.category_id and c.is_active
         where pc.product_id = p.id
         order by (c.parent_id is null), c.sort_order, c.id
         limit 1
      ), chain as (
        select * from leaf
        union all
        select c.id, c.parent_id, c.name, c.slug, chain.depth + 1
          from public.categories c join chain on c.id = chain.parent_id
      )
      select jsonb_agg(jsonb_build_object('name', name, 'slug', slug) order by depth desc) from chain), '[]'::jsonb)
  )
  from public.products p
  where p.slug = p_slug and p.status = 'active';
$$;
revoke all on function public.catalog_product(text) from public;
grant execute on function public.catalog_product(text) to anon, authenticated;

-- Live price + stock status per variant. Raw stock numbers stay staff-only
-- (decision D8): shoppers see in/low/out, plus "N left" once it's low.
create or replace function public.product_availability(p_product_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with settings as (select low_stock_threshold as t from public.store_settings limit 1)
  select case when not exists (select 1 from public.products p where p.id = p_product_id and p.status = 'active') then null
  else coalesce(jsonb_agg(jsonb_build_object(
      'id', v.id,
      'price_cents', v.price_cents,
      'compare_at_cents', v.compare_at_cents,
      'status', case when a.available <= 0 then 'out_of_stock'
                     when a.available <= (select t from settings) then 'low_stock'
                     else 'in_stock' end,
      'left', case when a.available between 1 and (select t from settings) then a.available end
    ) order by v.sort_order, v.id), '[]'::jsonb) end
  from public.product_variants v
  cross join lateral (
    select coalesce(sum(greatest(il.on_hand - il.reserved, 0)), 0)::integer as available
      from public.inventory_levels il
      join public.inventory_locations l on l.id = il.location_id and l.is_active
     where il.variant_id = v.id
  ) a
  where v.product_id = p_product_id and v.is_active;
$$;
revoke all on function public.product_availability(uuid) from public;
grant execute on function public.product_availability(uuid) to anon, authenticated;

-- Search box suggestions: matching product titles, categories and brands.
create or replace function public.search_suggestions(p_query text, p_limit integer default 8)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set pg_trgm.word_similarity_threshold = '0.4'
as $$
declare
  v_q text := nullif(left(btrim(coalesce(p_query, '')), 100), '');
  v_limit integer := least(greatest(coalesce(p_limit, 8), 1), 20);
  v_prefix tsquery;
begin
  if v_q is null or length(v_q) < 2 then
    return '[]'::jsonb;
  end if;
  -- "head pho" -> 'head':* & 'pho':*  (prefix match while typing)
  v_prefix := nullif(array_to_string(array(
                select quote_literal(w) || ':*'
                  from regexp_split_to_table(lower(regexp_replace(v_q, '[^[:alnum:][:space:]]', ' ', 'g')), '\s+') w
                 where w <> ''), ' & '), '')::tsquery;

  return coalesce((
    select jsonb_agg(jsonb_build_object('kind', s.kind, 'label', s.label, 'slug', s.slug)
                     order by s.kind_order, s.score desc, s.label)
      from (
        (select 1 as kind_order, 'category' as kind, c.name as label, c.slug,
                extensions.word_similarity(v_q, c.name) as score
           from public.categories c
          where c.is_active and (v_q operator(extensions.<%) c.name or c.name ilike v_q || '%')
          order by score desc
          limit 3)
        union all
        (select 2, 'product', t.title, t.slug, t.score
           from (select distinct on (p.title) p.title, p.slug,
                        extensions.word_similarity(v_q, p.title) as score
                   from public.products p
                  where p.status = 'active'
                    and ((v_prefix is not null and p.search_vector @@ v_prefix) or v_q operator(extensions.<%) p.title)
                  order by p.title, p.created_at desc) t
          order by t.score desc, t.title
          limit v_limit)
      ) s
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.search_suggestions(text, integer) from public;
grant execute on function public.search_suggestions(text, integer) to anon, authenticated;

-- URLs for sitemap.xml (PostgREST's row cap doesn't apply to a scalar result).
create or replace function public.catalog_sitemap()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'products', coalesce((select jsonb_agg(jsonb_build_object('slug', slug, 'updated_at', updated_at) order by slug)
                            from public.products where status = 'active'), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('slug', slug, 'updated_at', updated_at) order by slug)
                              from public.categories where is_active), '[]'::jsonb)
  );
$$;
revoke all on function public.catalog_sitemap() from public;
grant execute on function public.catalog_sitemap() to anon, authenticated;

-- -----------------------------------------------------------------------------
-- Revalidation worker API (service role only: the edge function).
-- -----------------------------------------------------------------------------
create or replace function public.revalidation_queue_read(p_qty integer default 100, p_visibility_seconds integer default 30)
returns table (msg_id bigint, read_ct integer, tags text[], request_id text)
language sql
security definer
set search_path = ''
as $$
  select m.msg_id, m.read_ct,
         array(select jsonb_array_elements_text(m.message -> 'tags')),
         m.message ->> 'request_id'
    from pgmq.read('storefront_revalidate', p_visibility_seconds, least(greatest(p_qty, 1), 500)) m;
$$;
revoke all on function public.revalidation_queue_read(integer, integer) from public, anon, authenticated;
grant execute on function public.revalidation_queue_read(integer, integer) to service_role;

create or replace function public.revalidation_queue_ack(p_msg_ids bigint[])
returns void
language sql
security definer
set search_path = ''
as $$
  select pgmq.delete('storefront_revalidate', p_msg_ids);
$$;
revoke all on function public.revalidation_queue_ack(bigint[]) from public, anon, authenticated;
grant execute on function public.revalidation_queue_ack(bigint[]) to service_role;

-- Failed batch: hide the messages again for p_delay_seconds (worker's backoff).
create or replace function public.revalidation_queue_retry(p_msg_ids bigint[], p_delay_seconds integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
begin
  foreach v_id in array p_msg_ids loop
    perform pgmq.set_vt('storefront_revalidate', v_id, least(greatest(p_delay_seconds, 1), 3600));
  end loop;
end;
$$;
revoke all on function public.revalidation_queue_retry(bigint[], integer) from public, anon, authenticated;
grant execute on function public.revalidation_queue_retry(bigint[], integer) to service_role;

-- Messages that keep failing move to pgmq's archive table (the dead-letter
-- queue shown on the admin Jobs page in phase 6).
create or replace function public.revalidation_queue_dead_letter(p_msg_ids bigint[])
returns void
language sql
security definer
set search_path = ''
as $$
  select pgmq.archive('storefront_revalidate', p_msg_ids);
$$;
revoke all on function public.revalidation_queue_dead_letter(bigint[]) from public, anon, authenticated;
grant execute on function public.revalidation_queue_dead_letter(bigint[]) to service_role;

-- Invoke an edge function from pg_cron. URL and shared secret live in Vault
-- (`functions_url`, `worker_secret`); without them this is a no-op, so a fresh
-- project doesn't error every few seconds before it's configured.
create or replace function private.invoke_worker(p_function text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'functions_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'worker_secret';
  if v_url is null or v_secret is null then
    return;
  end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/' || p_function,
    headers := jsonb_build_object('content-type', 'application/json', 'x-worker-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
end;
$$;
revoke all on function private.invoke_worker(text) from public;

-- Only call the worker when there is something to do.
create or replace function private.drain_revalidation_queue()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from pgmq.q_storefront_revalidate where vt <= now()) then
    perform private.invoke_worker('revalidate-worker');
  end if;
end;
$$;
revoke all on function private.drain_revalidation_queue() from public;

select cron.schedule('drain-storefront-revalidate', '5 seconds', 'select private.drain_revalidation_queue()');

-- -----------------------------------------------------------------------------
-- Scheduled publishing: draft products with publish_at in the past go live.
-- (The products trigger then queues their revalidation.)
-- -----------------------------------------------------------------------------
create or replace function private.publish_scheduled_products()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.products
     set status = 'active', publish_at = null
   where status = 'draft' and publish_at is not null and publish_at <= now();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function private.publish_scheduled_products() from public;

select cron.schedule('publish-scheduled-products', '* * * * *', 'select private.publish_scheduled_products()');

-- -----------------------------------------------------------------------------
-- Product image uploads (bucket `product-images` is public-read via the CDN).
-- -----------------------------------------------------------------------------
create policy "catalog.write uploads product images" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'product-images' and (select private.has_permission('catalog.write')));
create policy "catalog.write updates product images" on storage.objects
  for update to authenticated
  using (bucket_id = 'product-images' and (select private.has_permission('catalog.write')))
  with check (bucket_id = 'product-images' and (select private.has_permission('catalog.write')));
create policy "catalog.write deletes product images" on storage.objects
  for delete to authenticated
  using (bucket_id = 'product-images' and (select private.has_permission('catalog.write')));

select private.ensure_updated_at_triggers();
select private.harden_grants();
