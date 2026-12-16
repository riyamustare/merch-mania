-- After flash-sale.js: proves zero oversell straight from the database.
--   psql "$DATABASE_URL" -f tests/load/fixtures/verify-flash-sale.sql
select
  (select count(distinct oi.order_id) from public.order_items oi
     join public.orders o on o.id = oi.order_id
     join public.product_variants v on v.id = oi.variant_id
    where v.sku = 'LOAD-FLASH' and o.status <> 'cancelled')                          as orders,
  (select coalesce(sum(oi.qty), 0) from public.order_items oi
     join public.orders o on o.id = oi.order_id
     join public.product_variants v on v.id = oi.variant_id
    where v.sku = 'LOAD-FLASH' and o.status <> 'cancelled')                          as units_sold,
  (select sum(i.on_hand) from public.inventory_levels i join public.product_variants v on v.id = i.variant_id where v.sku = 'LOAD-FLASH') as on_hand,
  (select sum(i.reserved) from public.inventory_levels i join public.product_variants v on v.id = i.variant_id where v.sku = 'LOAD-FLASH') as reserved,
  (select count(*) from public.inventory_levels i where i.reserved > i.on_hand or i.reserved < 0) as oversold_rows;
