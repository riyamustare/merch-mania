-- Phase 3: storefront catalog API, search, availability, stock flag,
-- revalidation queue, scheduled publishing, image upload permissions.
begin;
\ir _helpers.psql
select no_plan();

-- ---------------------------------------------------------------- fixtures
select id as loc from public.inventory_locations where is_active order by code limit 1 \gset
insert into public.categories (id, name, slug) values ('00000000-0000-0000-0000-0000000ca001', 'T4 Root', 't4-root');
insert into public.categories (id, parent_id, name, slug) values
  ('00000000-0000-0000-0000-0000000ca002', '00000000-0000-0000-0000-0000000ca001', 'T4 Child', 't4-child');

insert into public.products (id, slug, title, description, brand, status) values
  ('00000000-0000-0000-0000-0000000a0001', 't4-zephyr-kettle', 'Zephyr Quartzite Kettle', 'A kettle.', 'T4Brand', 'active'),
  ('00000000-0000-0000-0000-0000000a0002', 't4-zephyr-draft', 'Zephyr Quartzite Draft', 'Not public.', 'T4Brand', 'draft');
insert into public.product_categories (product_id, category_id) values
  ('00000000-0000-0000-0000-0000000a0001', '00000000-0000-0000-0000-0000000ca002'),
  ('00000000-0000-0000-0000-0000000a0002', '00000000-0000-0000-0000-0000000ca002');
insert into public.product_variants (id, product_id, sku, title, options, price_cents, compare_at_cents) values
  ('00000000-0000-0000-0000-0000000b0001', '00000000-0000-0000-0000-0000000a0001', 'T4-K-S', 'S', '{"size":"S"}', 2000, 2500),
  ('00000000-0000-0000-0000-0000000b0002', '00000000-0000-0000-0000-0000000a0001', 'T4-K-L', 'L', '{"size":"L"}', 3000, null),
  ('00000000-0000-0000-0000-0000000b0003', '00000000-0000-0000-0000-0000000a0002', 'T4-D-S', 'S', '{"size":"S"}', 1000, null);
insert into public.inventory_levels (variant_id, location_id, on_hand) values
  ('00000000-0000-0000-0000-0000000b0001', :'loc', 50),
  ('00000000-0000-0000-0000-0000000b0002', :'loc', 0),
  ('00000000-0000-0000-0000-0000000b0003', :'loc', 50);

-- ---------------------------------------------------------------- listing (as anon)
select tests.as_anon();
select is((public.catalog_products(p_category_slug => 't4-root')) ->> 'total', '1',
  'root category lists products of its subcategories, drafts excluded');
select is((public.catalog_products(p_category_slug => 't4-root')) -> 'items' -> 0 ->> 'slug', 't4-zephyr-kettle', 'listing returns the active product');
select is((public.catalog_products(p_category_slug => 't4-root')) -> 'items' -> 0 ->> 'compare_at_cents', '2500', 'listing exposes the sale price');
select is(public.catalog_products(p_category_slug => 'no-such-category'), null, 'unknown category returns null (404)');
select is((public.catalog_products(p_query => 'zephyr quartzite')) ->> 'total', '1', 'search finds the active product only');
select is((public.catalog_products(p_query => 'zephyr quartzite')) ->> 'fuzzy', 'false', 'exact words use full-text search');
select is((public.catalog_products(p_query => 'zephir quartzyte')) -> 'items' -> 0 ->> 'slug', 't4-zephyr-kettle', 'typos fall back to trigram matching');
select is((public.catalog_products(p_query => 'zephir quartzyte')) ->> 'fuzzy', 'true', 'fuzzy flag is reported');
select is((public.catalog_products(p_category_slug => 't4-root', p_options => '{"size":["L"]}')) ->> 'total', '1', 'option filter matches any active variant');
select is((public.catalog_products(p_category_slug => 't4-root', p_options => '{"size":["XL"]}')) ->> 'total', '0', 'option filter excludes non-matching products');
select is((public.catalog_products(p_category_slug => 't4-root', p_price_min => 3500)) ->> 'total', '0', 'price filter (min above max price)');
select is((public.catalog_products(p_category_slug => 't4-root', p_price_max => 2500)) ->> 'total', '1', 'price filter (overlapping range)');
select is((public.catalog_products(p_category_slug => 't4-root', p_brands => array['Other'])) ->> 'total', '0', 'brand filter');
select throws_ok($$ select public.catalog_products(p_sort => 'drop table') $$, '22023', null, 'unknown sort is rejected');
select is(jsonb_array_length(public.catalog_facets('t4-root') -> 'options' -> 'size'), 2, 'facets list option values of active products');
select is(public.catalog_facets('no-such-category'), null, 'facets of unknown category are null');

-- ---------------------------------------------------------------- product + availability (as anon)
select is(public.catalog_product('t4-zephyr-draft'), null, 'draft product page is not served');
select is(jsonb_array_length(public.catalog_product('t4-zephyr-kettle') -> 'variants'), 2, 'product page lists active variants');
select is(public.catalog_product('t4-zephyr-kettle') -> 'breadcrumbs' -> 0 ->> 'slug', 't4-root', 'breadcrumb starts at the root category');
select is(public.product_availability('00000000-0000-0000-0000-0000000a0002'), null, 'no availability for drafts');
select is(public.product_availability('00000000-0000-0000-0000-0000000a0001') -> 0 ->> 'status', 'in_stock', 'stocked variant is in stock');
select is(public.product_availability('00000000-0000-0000-0000-0000000a0001') -> 0 ->> 'left', null, 'raw stock is not exposed when plentiful');
select is(public.product_availability('00000000-0000-0000-0000-0000000a0001') -> 1 ->> 'status', 'out_of_stock', 'empty variant is out of stock');
select ok(public.catalog_sitemap() -> 'products' @> '[{"slug":"t4-zephyr-kettle"}]', 'sitemap includes active products');
select ok(not (public.catalog_sitemap() -> 'products' @> '[{"slug":"t4-zephyr-draft"}]'), 'sitemap excludes drafts');
select is((select count(*) from public.inventory_levels)::int, 0, 'anon sees no raw stock rows');

-- ---------------------------------------------------------------- stock flag + low stock
select tests.as_postgres();
update public.inventory_levels set on_hand = 3 where variant_id = '00000000-0000-0000-0000-0000000b0001';
select tests.as_anon();
select is(public.product_availability('00000000-0000-0000-0000-0000000a0001') -> 0 ->> 'status', 'low_stock', 'low stock below the threshold');
select is(public.product_availability('00000000-0000-0000-0000-0000000a0001') -> 0 ->> 'left', '3', '"N left" shown once stock is low');

select tests.as_postgres();
select pgmq.purge_queue('storefront_revalidate');
update public.inventory_levels set reserved = 3 where variant_id = '00000000-0000-0000-0000-0000000b0001';
select is((select in_stock from public.product_stock where product_id = '00000000-0000-0000-0000-0000000a0001'), false,
  'reserving the last units flips the product to out of stock');
select ok(exists (select 1 from pgmq.q_storefront_revalidate where message -> 'tags' ? 'product:00000000-0000-0000-0000-0000000a0001'),
  'the stock flip queues a revalidation');
select tests.as_anon();
select is((public.catalog_products(p_category_slug => 't4-root', p_in_stock => true)) ->> 'total', '0', 'in-stock filter excludes it');

select tests.as_postgres();
select pgmq.purge_queue('storefront_revalidate');
update public.inventory_levels set reserved = 2 where variant_id = '00000000-0000-0000-0000-0000000b0001';
select is((select count(*) from pgmq.q_storefront_revalidate)::int, 1, 'back in stock queues one revalidation');
select pgmq.purge_queue('storefront_revalidate');
update public.inventory_levels set reserved = 1 where variant_id = '00000000-0000-0000-0000-0000000b0001';
select is((select count(*) from pgmq.q_storefront_revalidate)::int, 0, 'stock changes that do not flip the flag queue nothing');

-- ---------------------------------------------------------------- revalidation triggers
select pgmq.purge_queue('storefront_revalidate');
update public.products set title = 'Zephyr Quartzite Kettle 2' where id = '00000000-0000-0000-0000-0000000a0001';
select is((select count(*) from pgmq.q_storefront_revalidate)::int, 1, 'editing an active product queues one message');
select ok((select message -> 'tags' from pgmq.q_storefront_revalidate) @>
  '["product:00000000-0000-0000-0000-0000000a0001", "category:00000000-0000-0000-0000-0000000ca002", "category:00000000-0000-0000-0000-0000000ca001", "home", "search"]',
  'tags cover the product, its categories with ancestors, home and search');

select pgmq.purge_queue('storefront_revalidate');
update public.products set title = 'Draft edit' where id = '00000000-0000-0000-0000-0000000a0002';
select is((select count(*) from pgmq.q_storefront_revalidate)::int, 0, 'editing a draft queues nothing');

select pgmq.purge_queue('storefront_revalidate');
update public.product_variants set price_cents = 2100 where id = '00000000-0000-0000-0000-0000000b0001';
select ok(exists (select 1 from pgmq.q_storefront_revalidate where message -> 'tags' ? 'product:00000000-0000-0000-0000-0000000a0001'),
  'a variant price change revalidates the product');

select pgmq.purge_queue('storefront_revalidate');
update public.products set description = description || ' ' where status = 'active';
select is((select count(*) from pgmq.q_storefront_revalidate)::int, 1, 'a bulk update queues a single message');
select is((select message -> 'tags' from pgmq.q_storefront_revalidate), '["catalog"]'::jsonb, '... that flushes the whole catalog');

select pgmq.purge_queue('storefront_revalidate');
update public.categories set name = 'T4 Child Renamed' where id = '00000000-0000-0000-0000-0000000ca002';
select ok((select message -> 'tags' from pgmq.q_storefront_revalidate) @> '["categories", "category:00000000-0000-0000-0000-0000000ca002"]',
  'category changes revalidate navigation and the category');

-- ---------------------------------------------------------------- scheduled publishing
select pgmq.purge_queue('storefront_revalidate');
update public.products set publish_at = now() - interval '1 minute' where id = '00000000-0000-0000-0000-0000000a0002';
select is(private.publish_scheduled_products(), 1, 'scheduled draft is published');
select is((select status::text from public.products where id = '00000000-0000-0000-0000-0000000a0002'), 'active', '... and is active');
select ok(exists (select 1 from pgmq.q_storefront_revalidate where message -> 'tags' ? 'product:00000000-0000-0000-0000-0000000a0002'),
  '... and its pages are revalidated');

-- ---------------------------------------------------------------- worker API is service-role only
select ok(not has_function_privilege('anon', 'public.revalidation_queue_read(integer, integer)', 'execute'), 'anon cannot read the queue');
select ok(not has_function_privilege('authenticated', 'public.revalidation_queue_read(integer, integer)', 'execute'), 'authenticated cannot read the queue');
select ok(not has_function_privilege('authenticated', 'public.revalidation_queue_ack(bigint[])', 'execute'), 'authenticated cannot ack');
select ok(has_function_privilege('service_role', 'public.revalidation_queue_read(integer, integer)', 'execute'), 'service role can read the queue');
select ok(not has_function_privilege('anon', 'private.invoke_worker(text)', 'execute'), 'anon cannot invoke workers');

set local role service_role;
select is((select count(*) from public.revalidation_queue_read(10, 30))::int, 1, 'worker reads queued messages');
select is((select count(*) from public.revalidation_queue_read(10, 30))::int, 0, '... which are invisible while in flight');
reset role;

-- ---------------------------------------------------------------- image upload permissions
select tests.create_user('t4-catalog@example.com') as catalog \gset
select tests.make_staff(:'catalog', 'Catalog manager');
select tests.create_user('t4-shopper@example.com') as shopper \gset

select tests.authenticate_as(:'catalog');
select lives_ok($$ insert into storage.objects (bucket_id, name) values ('product-images', 't4/ok.webp') $$,
  'catalog staff can upload product images');
select tests.authenticate_as(:'shopper');
select throws_ok($$ insert into storage.objects (bucket_id, name) values ('product-images', 't4/nope.webp') $$,
  '42501', null, 'shoppers cannot upload product images');
select tests.authenticate_as(:'catalog', 'aal1');
select throws_ok($$ insert into storage.objects (bucket_id, name) values ('product-images', 't4/aal1.webp') $$,
  '42501', null, 'staff without MFA cannot upload');

select * from finish();
rollback;
