-- Load-test fixtures for cart.js / checkout.js / flash-sale.js. STAGING ONLY.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/load/fixtures/checkout.sql
-- Idempotent: re-run before every flash-sale run.
--
--   load-checkout-1..20  one variant each (LOAD-CHK-n), 100,000 units: cart/checkout runs never sell out.
--   load-flash-sale      one variant (LOAD-FLASH), exactly 50 units.
begin;

insert into public.products (slug, title, description, status)
select 'load-checkout-' || n, 'Load test item ' || n, 'Load-test fixture.', 'active'::public.product_status
  from generate_series(1, 20) n
union all
select 'load-flash-sale', 'Flash sale item', 'Load-test fixture: 50 units.', 'active'::public.product_status
on conflict (slug) do update set status = 'active';

insert into public.product_variants (product_id, sku, title, price_cents, weight_g)
select p.id, case when p.slug = 'load-flash-sale' then 'LOAD-FLASH' else 'LOAD-CHK-' || substring(p.slug from '\d+$') end,
       '', 1999, 500
  from public.products p where p.slug like 'load-checkout-%' or p.slug = 'load-flash-sale'
on conflict (sku) do update set is_active = true, price_cents = 1999, weight_g = 500;

-- Cancel orders left by earlier flash-sale runs: releases their stock, so the
-- count below starts from a clean 50.
select private.cancel_order_internal(o.id, 'load test reset')
  from public.orders o
 where o.status <> 'cancelled'
   and exists (select 1 from public.order_items oi join public.product_variants v on v.id = oi.variant_id
                where oi.order_id = o.id and v.sku = 'LOAD-FLASH');
delete from public.inventory_reservations r using public.product_variants v
 where r.variant_id = v.id and v.sku = 'LOAD-FLASH';

insert into public.inventory_levels (variant_id, location_id, on_hand, reserved)
select v.id, l.id, case when v.sku = 'LOAD-FLASH' then 50 else 100000 end, 0
  from public.product_variants v
 cross join (select id from public.inventory_locations order by name limit 1) l  -- one location
 where v.sku like 'LOAD-CHK-%' or v.sku = 'LOAD-FLASH'
on conflict (variant_id, location_id) do update set on_hand = excluded.on_hand, reserved = 0;

commit;

select v.sku, sum(i.on_hand) as on_hand, sum(i.reserved) as reserved
  from public.product_variants v join public.inventory_levels i on i.variant_id = v.id
 where v.sku = 'LOAD-FLASH' or v.sku = 'LOAD-CHK-1'
 group by v.sku order by v.sku;
