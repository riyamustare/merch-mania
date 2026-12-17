-- =============================================================================
-- Development / performance seed. Volumes match the load-test targets:
--   5,000 products (~12.5k variants), 20,000 customers, 50,000 orders.
-- Deterministic (setseed) so EXPLAIN plans and tests are reproducible.
--
-- Dev logins (password for all: Password123!):
--   owner@example.com, admin@example.com, catalog@example.com, orders@example.com,
--   support@example.com, warehouse@example.com, analyst@example.com
--   customer1@example.com … customer20000@example.com
-- Staff still need to enrol TOTP on first admin login (aal2 is mandatory).
-- =============================================================================

set app.skip_audit = 'on';
select setseed(0.42);

-- -----------------------------------------------------------------------------
-- Users (staff + customers)
-- -----------------------------------------------------------------------------
create temp table seed_hash as
select extensions.crypt('Password123!', extensions.gen_salt('bf', 6)) as hash;

create temp table seed_users (id uuid primary key, email text, phone text, full_name text, is_staff boolean, role_name text);

insert into seed_users
select gen_random_uuid(), email, null, full_name, true, role_name
from (values
  ('owner@example.com',     'Olivia Owner',      'Owner'),
  ('admin@example.com',     'Adam Admin',        'Admin'),
  ('catalog@example.com',   'Cara Catalog',      'Catalog manager'),
  ('orders@example.com',    'Oscar Orders',      'Order manager'),
  ('support@example.com',   'Sam Support',       'Support agent'),
  ('warehouse@example.com', 'Wendy Warehouse',   'Warehouse'),
  ('analyst@example.com',   'Ana Analyst',       'Read-only analyst')
) as s(email, full_name, role_name);

insert into seed_users
select gen_random_uuid(),
       format('customer%s@example.com', g),
       case when g % 3 = 0 then '1415' || lpad(g::text, 7, '0') end,
       (array['James','Mary','Robert','Patricia','John','Jennifer','Michael','Linda','David','Elizabeth',
              'William','Barbara','Richard','Susan','Joseph','Jessica','Thomas','Sarah','Chris','Karen',
              'Priya','Wei','Aisha','Diego','Yuki','Fatima','Lars','Chloe','Mateo','Amara'])[1 + (g * 7) % 30]
       || ' ' ||
       (array['Smith','Johnson','Williams','Brown','Jones','Garcia','Miller','Davis','Rodriguez','Martinez',
              'Hernandez','Lopez','Gonzalez','Wilson','Anderson','Thomas','Taylor','Moore','Jackson','Martin',
              'Patel','Chen','Khan','Silva','Tanaka','Okafor','Nielsen','Dubois','Rossi','Kim'])[1 + (g * 13) % 30],
       false, null
from generate_series(1, 20000) g;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, phone, phone_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current,
  phone_change, phone_change_token, reauthentication_token)
select '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated', u.email, h.hash, now(),
       u.phone, case when u.phone is not null then now() end,
       case when u.phone is not null
            then '{"provider":"email","providers":["email","phone"]}'::jsonb
            else '{"provider":"email","providers":["email"]}'::jsonb end,
       jsonb_build_object('full_name', u.full_name),
       now() - (random() * interval '700 days'), now(),
       '', '', '', '', '', '', '', ''
from seed_users u cross join seed_hash h;

insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select u.id::text, u.id,
       jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true, 'phone_verified', false),
       'email', now(), now(), now()
from seed_users u;

insert into public.staff_members (user_id, role_id)
select u.id, r.id from seed_users u join public.staff_roles r on r.name = u.role_name where u.is_staff;

-- Customer groups (profiles were created by the auth.users trigger in the default group).
update public.profiles p
   set customer_group_id = (select id from public.customer_groups where name = 'Wholesale')
 where p.email like 'customer%' and (substring(p.email from 'customer(\d+)@')::int % 20) = 0;
update public.profiles p
   set customer_group_id = (select id from public.customer_groups where name = 'VIP')
 where p.email like 'customer%' and (substring(p.email from 'customer(\d+)@')::int % 33) = 0;
update public.profiles p set status = 'blocked'
 where p.email like 'customer%' and (substring(p.email from 'customer(\d+)@')::int % 997) = 0;
update public.profiles p set created_at = u.created_at from auth.users u where u.id = p.id;

insert into public.customer_internal (profile_id, tags, notes)
select p.id,
       string_to_array((array['newsletter', 'b2b', 'vip,priority', 'fraud-check'])[1 + (abs(hashtext(p.id::text)) % 4)], ','),
       ''
from public.profiles p
where p.email like 'customer%' and abs(hashtext(p.id::text)) % 10 = 0;

insert into public.addresses (profile_id, label, full_name, phone, line1, city, region, postal_code, country, is_default)
select p.id, 'Home', p.full_name, p.phone,
       (100 + abs(hashtext(p.id::text)) % 9800)::text || ' ' ||
         (array['Market St','Oak Ave','Pine Rd','Maple Dr','Cedar Ln','Elm St','Lake View','Hill Rd'])[1 + abs(hashtext(p.id::text)) % 8],
       c.city, c.region, c.postal, c.country, true
from public.profiles p
cross join lateral (
  select * from (values
    ('San Francisco', 'CA', '94103', 'US'), ('New York', 'NY', '10001', 'US'), ('Austin', 'TX', '73301', 'US'),
    ('Seattle', 'WA', '98101', 'US'),       ('Chicago', 'IL', '60601', 'US'),  ('Toronto', 'ON', 'M5H 2N2', 'CA'),
    ('Vancouver', 'BC', 'V6B 1A1', 'CA'),   ('Berlin', 'BE', '10115', 'DE'),   ('Paris', 'IDF', '75001', 'FR'),
    ('Oakland', 'CA', '94607', 'US')
  ) as t(city, region, postal, country)
  offset (abs(hashtext(p.id::text || 'addr')) % 10) limit 1
) c
where not exists (select 1 from public.staff_members s where s.user_id = p.id);

-- -----------------------------------------------------------------------------
-- Inventory locations & delivery configuration
-- -----------------------------------------------------------------------------
insert into public.inventory_locations (code, name, address) values
  ('MAIN',  'Main warehouse',    '{"line1":"1 Warehouse Way","city":"Oakland","region":"CA","postal_code":"94607","country":"US"}'),
  ('STORE', 'Downtown store',    '{"line1":"500 Market St","city":"San Francisco","region":"CA","postal_code":"94103","country":"US"}');

insert into public.delivery_methods (code, name, type, base_fee_cents, free_over_cents, eta_min_days, eta_max_days, sort_order, config) values
  ('standard',      'Standard delivery',  'standard',      599,  7500, 3, 5, 10, '{"max_weight_g": 30000}'),
  ('express',       'Express delivery',   'express',      1499,  null, 1, 2, 20, '{"max_weight_g": 20000}'),
  ('same_day',      'Same-day delivery',  'same_day',     1999,  null, 0, 0, 30, '{"cutoff_time": "14:00", "max_weight_g": 15000}'),
  ('scheduled',     'Scheduled slot',     'scheduled',     999,  null, 1, 7, 40, '{}'),
  ('pickup',        'Store pickup',       'pickup',          0,  null, 0, 1, 50, '{}'),
  ('local_courier', 'Local courier',      'local_courier', 899,  5000, 0, 1, 60, '{}'),
  ('freight',       'Freight (pallet)',   'freight',      4999,  null, 5, 10, 70, '{}');

insert into public.delivery_zones (name, countries, regions, postal_patterns) values
  ('US - Bay Area', '{US}', '{CA}', '{"^94[0-9]{3}$","^95[0-1][0-9]{2}$"}'),
  ('US - All',      '{US}', '{}',   '{}'),
  ('Canada',        '{CA}', '{}',   '{}'),
  ('Europe',        '{DE,FR,NL,BE,IT,ES}', '{}', '{}');

insert into public.delivery_method_zones (method_id, zone_id, fee_override_cents)
select m.id, z.id,
       case when z.name = 'Europe' and m.code = 'standard' then 1999
            when z.name = 'Europe' and m.code = 'express'  then 3999
            when z.name = 'Canada' and m.code = 'standard' then 1299 end
from public.delivery_methods m cross join public.delivery_zones z
where (m.code in ('standard', 'express', 'freight'))
   or (m.code in ('same_day', 'scheduled', 'pickup', 'local_courier') and z.name = 'US - Bay Area');

insert into public.pickup_locations (method_id, name, address, hours)
select m.id, 'Downtown store',
       '{"line1":"500 Market St","city":"San Francisco","region":"CA","postal_code":"94103","country":"US"}',
       '{"mon-fri":"09:00-19:00","sat":"10:00-17:00"}'
from public.delivery_methods m where m.code = 'pickup';

insert into public.delivery_slots (method_id, date, start_time, end_time, capacity)
select m.id, d::date, t.s, t.e, 20
from public.delivery_methods m
cross join generate_series(current_date, current_date + 13, interval '1 day') d
cross join (values (time '09:00', time '12:00'), (time '12:00', time '15:00'), (time '15:00', time '18:00')) t(s, e)
where m.code in ('scheduled', 'same_day');

-- Wholesale: freight + pickup only. VIP: free shipping (incl. express).
insert into public.group_delivery_settings (customer_group_id, allowed_method_ids, default_method_id, free_shipping, cod_allowed)
select g.id,
       array(select id from public.delivery_methods where code in ('freight', 'pickup')),
       (select id from public.delivery_methods where code = 'freight'),
       false, false
from public.customer_groups g where g.name = 'Wholesale';
insert into public.group_delivery_settings (customer_group_id, free_shipping, cod_allowed)
select g.id, true, true from public.customer_groups g where g.name = 'VIP';

-- -----------------------------------------------------------------------------
-- Catalog: 10 top-level categories x 4 subcategories, 5,000 products
-- -----------------------------------------------------------------------------
insert into public.categories (name, slug, sort_order)
select n, lower(replace(n, ' & ', '-')), i * 10
from unnest(array['Apparel','Footwear','Home & Kitchen','Electronics','Beauty','Sports','Toys','Books','Garden','Office'])
     with ordinality as t(n, i);

insert into public.categories (parent_id, name, slug, sort_order)
select c.id, c.name || ' ' || s.n, c.slug || '-' || lower(s.n), s.i
from public.categories c
cross join unnest(array['Essentials','Premium','Outlet','New']) with ordinality as s(n, i)
where c.parent_id is null;

insert into public.products (slug, title, description, brand, status, seo_title, created_at)
select
  lower(regexp_replace(t.title, '[^a-zA-Z0-9]+', '-', 'g')) || '-' || g,
  t.title,
  t.title || ' made from durable ' || lower(t.material) || '. ' ||
    'Designed for everyday use, easy to care for and backed by our 1-year warranty.',
  (array['Northwind','Acme','Globex','Initech','Umbrella','Stark','Wayne','Hooli','Vandelay','Wonka',
         'Soylent','Cyberdyne','Tyrell','Aperture','Gringotts','Pied Piper','Massive','Oscorp','Duff','Monarch'])[1 + g % 20],
  case when g % 100 < 90 then 'active' when g % 100 < 97 then 'draft' else 'archived' end::public.product_status,
  left(t.title, 70),
  now() - ((g % 720) * interval '1 day')
from generate_series(1, 5000) g
cross join lateral (
  select
    (array['Classic','Modern','Vintage','Essential','Premium','Eco','Ultra','Compact','Deluxe','Everyday'])[1 + (g * 3) % 10]
    || ' ' || m.material || ' ' ||
    (array['Jacket','Sneaker','Mug','Lamp','Backpack','Watch','Headphones','Chair','Notebook','Bottle',
           'Blanket','Speaker','Wallet','Tent','Kettle','Desk','Scarf','Helmet','Planter','Puzzle'])[1 + (g * 7) % 20] as title,
    m.material
  from (select (array['Cotton','Leather','Steel','Bamboo','Wool','Ceramic','Oak','Canvas','Glass','Aluminium'])[1 + (g * 11) % 10] as material) m
) t;

insert into public.product_categories (product_id, category_id)
select p.id, c.id
from (select id, row_number() over (order by created_at, id) rn from public.products) p
join (select id, row_number() over (order by slug) rn from public.categories where parent_id is not null) c
  on c.rn = 1 + (p.rn % 40);
insert into public.product_categories (product_id, category_id)
select p.id, c.id
from (select id, row_number() over (order by created_at, id) rn from public.products) p
join (select id, row_number() over (order by slug) rn from public.categories where parent_id is null) c
  on c.rn = 1 + (p.rn % 10)
on conflict do nothing;

insert into public.product_variants (product_id, sku, title, options, price_cents, compare_at_cents, weight_g, sort_order)
select p.id,
       'SKU-' || lpad(p.rn::text, 5, '0') || '-' || v,
       sz.size || ' / ' || col.color,
       jsonb_build_object('size', sz.size, 'color', col.color),
       base.price + (v - 1) * 500,
       case when p.rn % 7 = 0 then (base.price + (v - 1) * 500) * 13 / 10 end,
       200 + (p.rn % 50) * 100,
       v
from (select id, row_number() over (order by created_at, id) rn from public.products) p
cross join lateral generate_series(1, 1 + (p.rn % 4)) v
cross join lateral (select 999 + ((p.rn * 37) % 200) * 100 as price) base
cross join lateral (select (array['S','M','L','XL'])[v] as size) sz
cross join lateral (select (array['Black','White','Navy','Olive','Red'])[1 + (p.rn % 5)] as color) col;

-- Images point at 24 shared placeholders (uploaded by `pnpm db:seed-images`).
insert into public.product_images (product_id, storage_path, alt, width, height, sort_order)
select p.id, format('placeholders/%s.webp', 1 + (abs(hashtext(p.id::text)) + i * 7) % 24), p.title || ' image ' || i, 1200, 1200, i
from public.products p cross join generate_series(1, 2) i;

insert into public.inventory_levels (variant_id, location_id, on_hand)
select v.id, l.id,
       case when abs(hashtext(v.id::text || l.code)) % 25 = 0 then 0
            else abs(hashtext(v.id::text || l.code)) % 200 end
from public.product_variants v cross join public.inventory_locations l;

-- -----------------------------------------------------------------------------
-- Orders: 50,000 over the last ~18 months
-- -----------------------------------------------------------------------------
create temp table seed_variants as
select row_number() over (order by v.id) as rn, v.id, v.product_id, v.sku, v.price_cents, v.title as vtitle, v.options, p.title
from public.product_variants v join public.products p on p.id = v.product_id
where p.status = 'active';

create temp table seed_customers as
select row_number() over (order by p.id) as rn, p.id, p.email, p.phone, to_jsonb(a) - 'id' - 'profile_id' - 'created_at' - 'updated_at' as addr
from public.profiles p join public.addresses a on a.profile_id = p.id and a.is_default;

create temp table seed_methods as
select row_number() over (order by sort_order) as rn, id, code, name, type, base_fee_cents, eta_min_days, eta_max_days
from public.delivery_methods where code in ('standard', 'express', 'pickup', 'local_courier');

create temp table seed_orders as
select gen_random_uuid() as id,
       g,
       c.id as profile_id, c.email, c.phone, c.addr,
       m.id as method_id, m.code as method_code,
       jsonb_build_object('code', m.code, 'name', m.name, 'type', m.type, 'eta_min_days', m.eta_min_days, 'eta_max_days', m.eta_max_days) as method_snapshot,
       case when m.code = 'pickup' then 0 else m.base_fee_cents end as shipping_cents,
       now() - (power(random(), 1.6) * interval '540 days') as placed_at,
       case when g % 100 < 85 then 'stripe' else 'cod' end as provider,
       1 + (g % 4) as item_count
from generate_series(1, 50000) g
cross join lateral (select 1 + floor(random() * (select count(*) from seed_customers) + 0 * g)::int as crn) r1
join seed_customers c on c.rn = r1.crn
cross join lateral (select 1 + floor(random() * 4 + 0 * g)::int as mrn) r2
join seed_methods m on m.rn = r2.mrn;

create temp table seed_order_items as
select o.id as order_id, v.id as variant_id, v.product_id, v.sku, v.title, v.vtitle, v.options, v.price_cents,
       1 + floor(random() * 3 + 0 * i)::int as qty
from seed_orders o
cross join lateral generate_series(1, o.item_count) i
cross join lateral (select 1 + floor(random() * (select count(*) from seed_variants) + 0 * i + 0 * o.g)::int as vrn) r
join seed_variants v on v.rn = r.vrn;

insert into public.orders (
  id, profile_id, contact_email, contact_phone, status, payment_status, fulfillment_status, payment_provider,
  delivery_method_id, delivery_method_snapshot, shipping_address, subtotal_cents, discount_cents, shipping_cents,
  tax_cents, total_cents, currency, idempotency_key, placed_at, cancelled_at, created_at, updated_at)
select o.id, o.profile_id, o.email, o.phone,
       st.status::public.order_status, st.payment::public.payment_status, st.fulfillment::public.fulfillment_status,
       o.provider, o.method_id, o.method_snapshot, o.addr,
       s.subtotal, 0, o.shipping_cents, round(s.subtotal * 0.0825)::int,
       s.subtotal + o.shipping_cents + round(s.subtotal * 0.0825)::int,
       'USD', gen_random_uuid(), o.placed_at,
       case when st.status = 'cancelled' then o.placed_at + interval '2 hours' end,
       o.placed_at, o.placed_at
from seed_orders o
join (select order_id, sum(price_cents * qty)::int as subtotal from seed_order_items group by order_id) s on s.order_id = o.id
cross join lateral (
  select * from (values
    -- status, payment, fulfillment
    ('cancelled',  'voided',  'cancelled'),
    ('pending',    case when o.provider = 'cod' then 'pending' else 'authorized' end, 'unfulfilled'),
    ('processing', case when o.provider = 'cod' then 'pending' else 'paid' end, 'packed'),
    ('completed',  'paid',    case when o.method_code = 'pickup' then 'picked_up' else 'delivered' end)
  ) as t(status, payment, fulfillment)
  offset (case
    when o.g % 20 = 0                              then 0
    when o.placed_at > now() - interval '2 days'   then 1
    when o.placed_at > now() - interval '7 days'   then 2
    else 3 end)
  limit 1
) st;

insert into public.order_items (order_id, variant_id, product_id, sku, title, variant_title, options, unit_price_cents, qty)
select order_id, variant_id, product_id, sku, title, vtitle, options, price_cents, qty from seed_order_items;

insert into public.payments (order_id, provider, provider_ref, amount_cents, currency, status, created_at, updated_at)
select o.id, o.payment_provider,
       case when o.payment_provider = 'stripe' then 'pi_seed_' || replace(o.id::text, '-', '') end,
       o.total_cents, o.currency,
       case o.payment_status when 'paid' then 'succeeded' when 'authorized' then 'authorized'
                             when 'voided' then 'cancelled' else 'pending' end::public.payment_record_status,
       o.placed_at, o.placed_at
from public.orders o;

insert into public.order_events (order_id, type, payload, is_public, created_at)
select o.id, 'order.placed', jsonb_build_object('total_cents', o.total_cents), true, o.placed_at from public.orders o
union all
select o.id, 'order.' || o.status::text, '{}'::jsonb, true, o.placed_at + interval '3 hours'
from public.orders o where o.status <> 'pending';

-- -----------------------------------------------------------------------------
-- Discounts, flags, content
-- -----------------------------------------------------------------------------
insert into public.discounts (code, title, type, value, min_subtotal_cents, usage_limit, per_customer_limit) values
  ('WELCOME10', '10% off first order', 'percent',       1000, 0,    null, 1),
  ('SAVE5',     '$5 off over $50',     'fixed',          500, 5000, 10000, null),
  ('FREESHIP',  'Free shipping',       'free_shipping',    0, 2500, null, null);
insert into public.discounts (code, title, type, value, config, eligible_group_ids) values
  (null, 'VIP: buy 2 get 1 free', 'bxgy', 0, '{"buy_qty":2,"get_qty":1,"get_percent_bps":10000}',
   array(select id from public.customer_groups where name = 'VIP'));

insert into public.feature_flags (key, description, enabled) values
  ('storefront.search_suggestions', 'Show typo-tolerant search suggestions', true),
  ('checkout.captcha',              'Require CAPTCHA at checkout',            false);

insert into public.content_blocks (key, type, title, body, sort_order) values
  ('home.hero', 'banner', 'Winter sale', '{"headline":"Up to 40% off","cta":{"label":"Shop now","href":"/c/outlet"}}', 1);

-- The seed's stores and delivery zones are in the Bay Area.
update public.store_settings set timezone = 'America/Los_Angeles';

-- Refresh planner statistics after the bulk load.
analyze;

reset app.skip_audit;

-- -----------------------------------------------------------------------------
-- Local worker wiring (Vault). pg_cron -> pg_net -> edge functions via Kong on
-- the Docker network. Hosted projects set these once in the SQL editor
-- (see README → Background workers). Local-only values, not secrets.
-- -----------------------------------------------------------------------------
select vault.create_secret('http://supabase_kong_ecom:8000/functions/v1', 'functions_url');
select vault.create_secret('local-worker-secret', 'worker_secret');

-- Seeding queued revalidations for a storefront that has nothing cached yet.
select pgmq.purge_queue('storefront_revalidate');

-- Dashboard materialized views over the seeded orders (pg_cron refreshes them every 5 minutes after this).
select private.refresh_dashboard();
