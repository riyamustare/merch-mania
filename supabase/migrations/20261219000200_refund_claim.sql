-- Card refunds: one gateway call at a time per refund.
--
-- A card refund stays "pending" while the admin server calls the gateway, then
-- admin_refund_finalize records the outcome. Stripe dedupes repeated calls with
-- its idempotency key, but Razorpay has none: we look for an earlier refund
-- carrying our refund id, and two calls running at once (a double click, two
-- staff members, a retry while the first is still in flight) can both miss it
-- and both pay out. The server now claims the refund here before calling the
-- gateway; a second caller is told it is already being processed.
--
-- The claim lives in its own private table so it doesn't touch public.refunds
-- (no audit log noise, no change to the refund rows the admin reads). It lapses
-- after two minutes, so a server that died mid-call doesn't block a retry for good.

create table private.refund_claims (
  refund_id     uuid primary key references public.refunds (id) on delete cascade,
  claimed_until timestamptz not null
);
revoke all on table private.refund_claims from public, anon, authenticated;

-- Claim (p_release false) or release (p_release true) a pending refund.
-- Returns true when the caller holds the claim (or has released it), false when
-- someone else holds it or the refund is no longer pending.
create or replace function public.admin_refund_claim(p_refund_id uuid, p_release boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_permission('orders.refund');
  if p_release then
    delete from private.refund_claims where refund_id = p_refund_id;
    return true;
  end if;
  if not exists (select 1 from public.refunds where id = p_refund_id and status = 'pending') then
    return false;
  end if;
  -- A concurrent claim waits on the row lock, then sees the fresh claim and gets nothing.
  insert into private.refund_claims as c (refund_id, claimed_until)
  values (p_refund_id, now() + interval '2 minutes')
  on conflict (refund_id) do update set claimed_until = excluded.claimed_until
   where c.claimed_until < now();
  return found;
end;
$$;
revoke all on function public.admin_refund_claim(uuid, boolean) from public, anon;
grant execute on function public.admin_refund_claim(uuid, boolean) to authenticated;
