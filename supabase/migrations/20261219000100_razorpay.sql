-- Razorpay as a second online payment gateway, next to Stripe.
--
-- Each order keeps the gateway it was paid with (orders.payment_provider,
-- payments.provider), so refunds and cancellations always go back to the
-- gateway that took the money. store_settings.card_provider only decides which
-- gateway *new* checkouts use: switching it never touches existing orders.

alter table public.orders   drop constraint orders_payment_provider_check;
alter table public.orders   add constraint orders_payment_provider_check check (payment_provider in ('stripe', 'razorpay', 'cod'));
alter table public.payments drop constraint payments_provider_check;
alter table public.payments add constraint payments_provider_check check (provider in ('stripe', 'razorpay', 'cod'));

-- "stripe_enabled" really meant "online payments on"; the gateway is now separate.
alter table public.store_settings rename column stripe_enabled to card_enabled;
alter table public.store_settings
  add column card_provider text not null default 'stripe' check (card_provider in ('stripe', 'razorpay'));

-- Payment columns are Owner-only (settings.payments), even though the row is
-- otherwise editable with settings.store. Service-role/SQL changes (no user) pass.
create or replace function private.guard_payment_settings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null
     and (new.card_enabled, new.cod_enabled, new.card_provider) is distinct from (old.card_enabled, old.cod_enabled, old.card_provider)
     and not private.has_permission('settings.payments') then
    raise exception 'permission denied: settings.payments' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_payment_settings() from public;
create trigger store_settings_guard_payments
  before update on public.store_settings
  for each row execute function private.guard_payment_settings();

create or replace function public.admin_update_payment_settings(p_card_enabled boolean, p_card_provider text, p_cod_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.store_settings;
begin
  perform private.require_permission('settings.payments');
  if p_card_provider is null or p_card_provider not in ('stripe', 'razorpay') then
    perform private.checkout_error('invalid_request', '{"field":"card_provider"}');
  end if;
  if p_card_enabled is null or p_cod_enabled is null then
    perform private.checkout_error('invalid_request', '{"field":"enabled"}');
  end if;
  update public.store_settings
     set card_enabled = p_card_enabled, card_provider = p_card_provider, cod_enabled = p_cod_enabled,
         updated_by = (select auth.uid()), updated_at = now()
   where id -- the single settings row (also required by safeupdate for API calls)
   returning * into s;
  return jsonb_build_object('card_enabled', s.card_enabled, 'card_provider', s.card_provider, 'cod_enabled', s.cod_enabled);
end;
$$;
revoke all on function public.admin_update_payment_settings(boolean, text, boolean) from public, anon;
grant execute on function public.admin_update_payment_settings(boolean, text, boolean) to authenticated;

-- Quote: offers the active gateway (place_order and admin_create_order accept
-- only what the quote offers, so this is the single switch).
create or replace function private.compute_quote(
  p_cart_id uuid, p_profile_id uuid, p_address jsonb,
  p_method_id uuid, p_slot_id uuid, p_pickup_location_id uuid,
  p_discount_code text, p_customer_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s            public.store_settings;
  v_group      uuid;
  v_all        jsonb;
  v_lines      jsonb;
  v_problems   jsonb;
  v_subtotal   integer;
  v_weight     integer;
  v_products   uuid[];
  v_disc       jsonb;
  v_merch      integer;
  v_methods    jsonb := '[]'::jsonb;
  v_selected   jsonb;
  v_fee        integer := 0;
  v_ship_disc  integer := 0;
  v_shipping   integer := 0;
  v_taxable    integer;
  v_tax        integer;
  v_total      integer;
  v_providers  text[] := '{}'::text[];
  v_cod        boolean;
begin
  select * into s from public.store_settings limit 1;
  if p_profile_id is not null then
    select p.customer_group_id into v_group from public.profiles p where p.id = p_profile_id;
  end if;

  v_all := case when p_cart_id is null then '[]'::jsonb
                else private.cart_lines(p_cart_id, private.group_discount_bps(p_profile_id)) end;
  select coalesce(jsonb_agg(l order by o), '[]'::jsonb) into v_lines
    from jsonb_array_elements(v_all) with ordinality t(l, o) where (l ->> 'purchasable')::boolean;
  select coalesce(jsonb_agg(case
           when not (l ->> 'purchasable')::boolean
             then jsonb_build_object('code', 'item_unavailable', 'variant_id', l -> 'variant_id', 'title', l -> 'title')
           else jsonb_build_object('code', 'out_of_stock', 'variant_id', l -> 'variant_id', 'title', l -> 'title',
                                   'requested', l -> 'qty', 'available', l -> 'available') end), '[]'::jsonb)
    into v_problems
    from jsonb_array_elements(v_all) l
   where not (l ->> 'purchasable')::boolean or (l ->> 'qty')::integer > (l ->> 'available')::integer;

  select coalesce(sum((l ->> 'unit_price_cents')::integer * (l ->> 'qty')::integer), 0),
         coalesce(sum((l ->> 'weight_g')::integer * (l ->> 'qty')::integer), 0),
         coalesce(array_agg(distinct (l ->> 'product_id')::uuid), '{}')
    into v_subtotal, v_weight, v_products
    from jsonb_array_elements(v_lines) l;

  v_disc := private.evaluate_discounts(v_lines, v_subtotal, v_group, p_discount_code, p_customer_key);
  v_merch := v_subtotal - (v_disc ->> 'discount_cents')::integer;

  if p_address is not null then
    v_methods := private.delivery_options(p_profile_id, p_address, v_weight, v_products, v_merch);
  end if;
  select m into v_selected from jsonb_array_elements(v_methods) m where (m ->> 'id')::uuid = p_method_id;
  if v_selected is not null then
    v_fee := (v_selected ->> 'fee_cents')::integer;
    v_ship_disc := case when (v_disc ->> 'free_shipping')::boolean then v_fee else 0 end;
    v_shipping := v_fee - v_ship_disc;
  end if;

  v_taxable := v_merch + v_shipping;
  if s.tax_mode = 'inclusive' then
    v_tax := v_taxable - ((v_taxable::bigint * 10000 + (10000 + s.tax_rate_bps) / 2) / (10000 + s.tax_rate_bps))::integer;
    v_total := v_taxable;
  else
    v_tax := private.apply_bps(v_taxable, s.tax_rate_bps);
    v_total := v_taxable + v_tax;
  end if;

  -- Online payments go to whichever gateway the store has switched on.
  if s.card_enabled then v_providers := v_providers || s.card_provider; end if;
  if p_profile_id is not null then
    select coalesce(a.cod_allowed, g.cod_allowed, true) into v_cod
      from public.profiles p
      left join public.account_delivery_settings a on a.profile_id = p.id
      left join public.group_delivery_settings g on g.customer_group_id = p.customer_group_id
     where p.id = p_profile_id;
  end if;
  if s.cod_enabled and coalesce(v_cod, true) then v_providers := v_providers || 'cod'::text; end if;

  return jsonb_build_object(
    'currency', s.currency,
    'items', (select coalesce(jsonb_agg(l || jsonb_build_object(
                 'line_subtotal_cents', (l ->> 'unit_price_cents')::integer * (l ->> 'qty')::integer,
                 'discount_cents', coalesce((v_disc -> 'line_discounts' ->> (l ->> 'variant_id'))::integer, 0)) order by o), '[]'::jsonb)
                from jsonb_array_elements(v_all) with ordinality t(l, o)),
    'item_count', (select coalesce(sum((l ->> 'qty')::integer), 0) from jsonb_array_elements(v_lines) l),
    'weight_g', v_weight,
    'subtotal_cents', v_subtotal,
    'discount_cents', (v_disc ->> 'discount_cents')::integer,
    'discounts', v_disc -> 'applied',
    'discount_code', v_disc -> 'code',
    'discount_code_status', v_disc -> 'code_status',
    'free_shipping', (v_disc ->> 'free_shipping')::boolean,
    'address', p_address,
    'address_complete', private.address_is_complete(p_address),
    'delivery_methods', v_methods,
    'default_delivery_method_id', private.default_delivery_method(p_profile_id, v_methods),
    'delivery_method_id', v_selected -> 'id',
    'delivery_method', v_selected,
    'slot_ok', v_selected is not null and (not (v_selected ->> 'requires_slot')::boolean
               or exists (select 1 from jsonb_array_elements(v_selected -> 'slots') x where (x ->> 'id')::uuid = p_slot_id)),
    'pickup_ok', v_selected is not null and (v_selected ->> 'type' <> 'pickup'
               or exists (select 1 from jsonb_array_elements(v_selected -> 'pickup_locations') x where (x ->> 'id')::uuid = p_pickup_location_id)),
    'shipping_fee_cents', v_fee,
    'shipping_discount_cents', v_ship_disc,
    'shipping_cents', v_shipping,
    'tax_mode', s.tax_mode,
    'tax_cents', v_tax,
    'total_cents', v_total,
    'payment_providers', to_jsonb(v_providers),
    'problems', v_problems);
end;
$$;

-- Card orders of either gateway expire unpaid.
create or replace function private.expire_unpaid_orders(p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  r       record;
begin
  for r in
    select distinct o.id
      from public.inventory_reservations ir
      join public.orders o on o.id = ir.order_id
     where ir.expires_at < now()
       and o.status = 'pending' and o.payment_provider in ('stripe', 'razorpay')
       and o.payment_status in ('pending', 'failed')
     limit p_limit
  loop
    if private.cancel_order_internal(r.id, 'payment_timeout') then
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

-- Records the gateway's payment reference for an order (Stripe PaymentIntent
-- `pi_…` or Razorpay order `order_…`), created by the storefront server. First
-- write wins; returns the reference that is stored. The webhook still checks
-- amount, currency and the order id in metadata/notes before marking it paid.
create or replace function public.checkout_attach_payment(p_order_id uuid, p_access_token uuid, p_provider_ref text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref      text;
  v_provider text;
begin
  select p.provider_ref, p.provider into v_ref, v_provider
    from public.payments p join public.orders o on o.id = p.order_id
   where o.id = p_order_id and o.access_token = p_access_token and p.provider in ('stripe', 'razorpay')
   order by p.created_at desc limit 1
     for update of p;
  if not found then
    perform private.checkout_error('order_not_found');
  end if;
  if p_provider_ref is null
     or (v_provider = 'stripe' and p_provider_ref !~ '^pi_[A-Za-z0-9_]{6,200}$')
     or (v_provider = 'razorpay' and p_provider_ref !~ '^order_[A-Za-z0-9]{6,40}$') then
    perform private.checkout_error('invalid_request', '{"field":"provider_ref"}');
  end if;
  if v_ref is null then
    update public.payments set provider_ref = p_provider_ref
     where order_id = p_order_id and provider = v_provider and provider_ref is null;
    v_ref := p_provider_ref;
  end if;
  return v_ref;
end;
$$;

-- Applies one Razorpay webhook event, with the same guarantees as
-- apply_stripe_event: idempotent, order-independent (a late payment.failed never
-- undoes paid), amount/currency must match, unknown payments are retried.
-- payments.provider_ref is the Razorpay order id (order_…); the Razorpay payment
-- (pay_…) is kept in payments.raw.
create or replace function private.apply_razorpay_event(p_type text, p_payload jsonb, p_request_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment jsonb := p_payload -> 'payload' -> 'payment' -> 'entity';
  v_rorder  jsonb := p_payload -> 'payload' -> 'order' -> 'entity';
  v_ref     text  := coalesce(v_payment ->> 'order_id', v_rorder ->> 'id');
  v_meta_id uuid;
  v_pay     public.payments;
  o         public.orders;
  v_amount  integer;
  v_cur     text;
begin
  if p_type not in ('payment.captured', 'order.paid', 'payment.failed') or v_ref is null then
    return;
  end if;
  begin
    v_meta_id := coalesce(v_payment -> 'notes' ->> 'order_id', v_rorder -> 'notes' ->> 'order_id')::uuid;
  exception when others then
    v_meta_id := null;
  end;

  select * into v_pay from public.payments where provider = 'razorpay' and provider_ref = v_ref for update;
  if not found and v_meta_id is not null then
    select * into v_pay from public.payments
     where order_id = v_meta_id and provider = 'razorpay' and provider_ref is null
     order by created_at desc limit 1 for update;
    if found then
      update public.payments set provider_ref = v_ref where id = v_pay.id;
    end if;
  end if;
  if v_pay.id is null then
    raise exception 'payment for % not found yet', v_ref;
  end if;
  select * into o from public.orders where id = v_pay.order_id for update;

  if v_meta_id is not null and v_meta_id <> o.id then
    insert into public.order_events (order_id, type, payload, request_id)
    values (o.id, 'payment.mismatch', jsonb_build_object('razorpay_order', v_ref, 'metadata_order_id', v_meta_id), p_request_id);
    return;
  end if;

  if p_type in ('payment.captured', 'order.paid') then
    if v_pay.status = 'succeeded' then return; end if;
    -- Amounts are in the currency's smallest unit (paise), like our cents.
    v_amount := coalesce((v_payment ->> 'amount')::integer, (v_rorder ->> 'amount_paid')::integer);
    v_cur := upper(coalesce(v_payment ->> 'currency', v_rorder ->> 'currency'));
    if v_amount is distinct from o.total_cents or v_cur is distinct from o.currency then
      insert into public.order_events (order_id, type, payload, request_id)
      values (o.id, 'payment.mismatch', jsonb_build_object('razorpay_order', v_ref, 'amount', v_amount,
              'currency', v_cur, 'expected', o.total_cents), p_request_id);
      return;
    end if;
    update public.payments set status = 'succeeded', raw = coalesce(v_payment, v_rorder) where id = v_pay.id;
    if o.status = 'cancelled' then
      update public.orders set payment_status = 'paid' where id = o.id;
      insert into public.order_events (order_id, type, payload, request_id)
      values (o.id, 'payment.received_after_cancellation', jsonb_build_object('razorpay_order', v_ref, 'action', 'refund'), p_request_id);
    else
      update public.orders
         set payment_status = 'paid', status = case when status = 'pending' then 'confirmed' else status end
       where id = o.id;
      update public.inventory_reservations set expires_at = 'infinity' where order_id = o.id;
      insert into public.order_events (order_id, type, payload, is_public, request_id)
      values (o.id, 'payment.succeeded', jsonb_build_object('amount_cents', v_amount), true, p_request_id);
    end if;

  elsif p_type = 'payment.failed' then
    -- Razorpay lets the shopper retry on the same order, so a failure only
    -- marks this attempt; a later capture still succeeds.
    if v_pay.status not in ('pending', 'requires_action', 'failed') then return; end if;
    update public.payments set status = 'failed', raw = v_payment where id = v_pay.id;
    update public.orders set payment_status = 'failed' where id = o.id and payment_status = 'pending';
    insert into public.order_events (order_id, type, payload, is_public, request_id)
    values (o.id, 'payment.failed', jsonb_build_object('message', left(v_payment ->> 'error_description', 300)), true, p_request_id);
  end if;
end;
$$;
revoke all on function private.apply_razorpay_event(text, jsonb, text) from public;

-- Queue worker: dispatch by gateway.
create or replace function private.process_payment_events(p_batch integer default 50)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  m       record;
  ev      public.webhook_events;
  v_count integer := 0;
begin
  for m in select * from pgmq.read('payment_events', 60, p_batch) loop
    begin
      select * into ev from public.webhook_events where id = (m.message ->> 'webhook_event_id')::uuid for update;
      if found and ev.processed_at is null then
        if ev.provider = 'stripe' then
          perform private.apply_stripe_event(ev.type, ev.payload, m.message ->> 'request_id');
        elsif ev.provider = 'razorpay' then
          perform private.apply_razorpay_event(ev.type, ev.payload, m.message ->> 'request_id');
        end if;
        update public.webhook_events set processed_at = now(), attempts = attempts + 1, error = null where id = ev.id;
      end if;
      perform pgmq.delete('payment_events', m.msg_id);
      v_count := v_count + 1;
    exception when others then
      update public.webhook_events set attempts = attempts + 1, error = left(sqlerrm, 500)
       where id = (m.message ->> 'webhook_event_id')::uuid;
      if m.read_ct >= 8 then
        perform pgmq.archive('payment_events', m.msg_id); -- dead letter
      else
        perform pgmq.set_vt('payment_events', m.msg_id, least(600, 10 * power(2, m.read_ct - 1)::integer));
      end if;
    end;
  end loop;
  return v_count;
end;
$$;

-- Refunds: both gateways are settled by the admin server action.
create or replace function public.admin_refund_create(
  p_order_id uuid,
  p_amount_cents integer,
  p_reason text,
  p_idempotency_key uuid,
  p_items jsonb default '[]'::jsonb,
  p_restock boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o        public.orders;
  r        public.refunds;
  pm       public.payments;
  v_reason text := left(nullif(trim(coalesce(p_reason, '')), ''), 500);
  v_items  jsonb;
  v_bad    boolean;
begin
  perform private.require_permission('orders.refund');
  if p_idempotency_key is null then
    perform private.checkout_error('invalid_request', '{"field":"idempotency_key"}');
  end if;

  select * into o from public.orders where id = p_order_id for update;
  if not found then
    perform private.checkout_error('not_found');
  end if;

  select * into r from public.refunds where idempotency_key = p_idempotency_key;
  if found then
    if r.order_id <> o.id then
      perform private.checkout_error('idempotency_conflict');
    end if;
    select * into pm from public.payments where id = r.payment_id;
    return jsonb_build_object('refund', to_jsonb(r), 'replayed', true, 'provider', pm.provider, 'provider_ref', pm.provider_ref);
  end if;

  if o.payment_status not in ('paid', 'partially_refunded') then
    perform private.checkout_error('not_refundable', jsonb_build_object('payment_status', o.payment_status));
  end if;
  if v_reason is null then
    perform private.checkout_error('reason_required');
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > o.total_cents - o.refunded_cents then
    perform private.checkout_error('invalid_amount', jsonb_build_object('max_cents', o.total_cents - o.refunded_cents));
  end if;

  select pm2.* into pm from public.payments pm2
   where pm2.order_id = o.id and pm2.status in ('succeeded', 'partially_refunded')
   order by pm2.created_at desc limit 1;
  if not found then
    perform private.checkout_error('not_refundable', '{"reason":"no_captured_payment"}');
  end if;

  -- Items: [{order_item_id, qty}], each within what is left to refund.
  if jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array' then
    perform private.checkout_error('invalid_items');
  end if;
  with req as (
    select (i ->> 'order_item_id')::uuid as id, sum((i ->> 'qty')::integer)::integer as qty
      from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) i
     group by 1
  )
  select exists (
           select 1 from req left join public.order_items oi on oi.id = req.id and oi.order_id = o.id
            where oi.id is null or req.qty is null or req.qty < 1 or req.qty > oi.qty - oi.refunded_qty),
         coalesce((select jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'variant_id', oi.variant_id,
                                                      'sku', oi.sku, 'qty', req.qty) order by oi.id)
                     from req join public.order_items oi on oi.id = req.id), '[]'::jsonb)
    into v_bad, v_items;
  if v_bad then
    perform private.checkout_error('invalid_items');
  end if;

  update public.order_items oi set refunded_qty = oi.refunded_qty + (x ->> 'qty')::integer
    from jsonb_array_elements(v_items) x
   where oi.id = (x ->> 'order_item_id')::uuid;
  update public.orders set refunded_cents = refunded_cents + p_amount_cents where id = o.id;

  insert into public.refunds (order_id, payment_id, amount_cents, reason, items, restock, status, created_by, idempotency_key)
  values (o.id, pm.id, p_amount_cents, v_reason, v_items, coalesce(p_restock, true), 'pending', (select auth.uid()), p_idempotency_key)
  returning * into r;

  insert into public.order_events (order_id, type, payload, is_public, actor_id, request_id)
  values (o.id, 'refund.requested', jsonb_build_object('refund_id', r.id, 'amount_cents', p_amount_cents, 'reason', v_reason),
          false, (select auth.uid()), left(private.request_header('x-request-id'), 100));

  if pm.provider not in ('stripe', 'razorpay') then
    r := private.refund_finalize(r.id, 'succeeded', null);
  end if;

  return jsonb_build_object('refund', to_jsonb(r), 'replayed', false, 'provider', pm.provider, 'provider_ref', pm.provider_ref);
end;
$$;
