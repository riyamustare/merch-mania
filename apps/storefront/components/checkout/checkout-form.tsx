"use client";

import { formatMoney } from "@ecom/core";
import { Alert, Button, Field, Input } from "@ecom/ui";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { notifyCartChanged } from "@/lib/cart-client";
import {
  CheckoutApiError,
  DISCOUNT_STATUS_TEXT,
  formatHours,
  isOnlinePayment,
  postJson,
  PROVIDER_LABEL,
  type DeliveryOption,
  type OrderResult,
  type PaymentProviderName,
  type Quote,
} from "@/lib/checkout-types";

export interface SavedAddress {
  id: string;
  label: string;
  full_name: string;
  phone: string | null;
  line1: string;
  line2: string | null;
  city: string;
  region: string | null;
  postal_code: string | null;
  country: string;
  is_default: boolean;
}

interface AddressForm {
  fullName: string;
  phone: string;
  line1: string;
  line2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

const EMPTY_ADDRESS: AddressForm = { fullName: "", phone: "", line1: "", line2: "", city: "", region: "", postalCode: "", country: "US" };

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => { setV(value); }, ms);
    return () => { clearTimeout(t); };
  }, [value, ms]);
  return v;
}

function addressPayload(a: AddressForm) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(a) as [string, string][]) if (v.trim()) out[k] = v.trim();
  // Only a country is needed to estimate delivery options.
  return out.country && out.country.length === 2 ? out : undefined;
}

function etaText(m: DeliveryOption): string {
  if (m.type === "pickup") return "Collect in store";
  if (m.requires_slot) return "Choose a time slot";
  if (m.eta_max_days <= 0) return "Today";
  return m.eta_min_days === m.eta_max_days ? `${String(m.eta_max_days)} day${m.eta_max_days === 1 ? "" : "s"}` : `${String(m.eta_min_days)}–${String(m.eta_max_days)} days`;
}

export function CheckoutForm({
  signedIn,
  addresses,
  contact: initialContact,
}: {
  signedIn: boolean;
  addresses: SavedAddress[];
  contact: { email: string | null; phone: string | null };
}) {
  const router = useRouter();
  const [email, setEmail] = useState(initialContact.email ?? "");
  const [phone, setPhone] = useState(initialContact.phone ?? "");
  const [addressId, setAddressId] = useState<string | null>(addresses[0]?.id ?? null);
  const [address, setAddress] = useState<AddressForm>(EMPTY_ADDRESS);
  const [methodId, setMethodId] = useState<string | null>(null);
  const [slotId, setSlotId] = useState<string | null>(null);
  const [pickupId, setPickupId] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [provider, setProvider] = useState<PaymentProviderName | null>(null);
  const [note, setNote] = useState("");
  // One key per checkout: retries (double clicks, timeouts) can't create a second order.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState<string | null>(null);

  const debouncedAddress = useDebounced(address, 400);
  const debouncedEmail = useDebounced(email, 400);
  // The last quote decides which choices are still valid. Choices that no
  // longer apply (address changed, slot filled) fall back to defaults; the
  // next quote then prices the effective choice.
  const [lastQuote, setLastQuote] = useState<Quote | null>(null);
  const eff = useMemo(() => {
    const methods = lastQuote?.delivery_methods ?? [];
    const m = methods.find((x) => x.id === methodId)
      ?? methods.find((x) => x.id === lastQuote?.default_delivery_method_id)
      ?? methods[0];
    const slot = m?.slots.find((s) => s.id === slotId)?.id ?? null;
    const pickup = m?.type === "pickup"
      ? (m.pickup_locations.find((p) => p.id === pickupId)?.id ?? (m.pickup_locations.length === 1 ? (m.pickup_locations[0]?.id ?? null) : null))
      : null;
    const providers = lastQuote?.payment_providers ?? [];
    const prov = provider && providers.includes(provider) ? provider : (providers[0] ?? null);
    return { methodId: m?.id ?? null, slotId: slot, pickupId: pickup, provider: prov };
  }, [lastQuote, methodId, slotId, pickupId, provider]);

  const selection = useMemo(
    () => ({
      addressId: addressId ?? undefined,
      address: addressId ? undefined : addressPayload(debouncedAddress),
      deliveryMethodId: eff.methodId ?? undefined,
      deliverySlotId: eff.slotId ?? undefined,
      pickupLocationId: eff.pickupId ?? undefined,
      discountCode: code ?? undefined,
      // Lets per-customer code limits apply to guests too.
      contact: !signedIn && /.+@.+\..+/.test(debouncedEmail) ? { email: debouncedEmail } : undefined,
    }),
    [addressId, debouncedAddress, eff.methodId, eff.slotId, eff.pickupId, code, signedIn, debouncedEmail],
  );

  const quoteQuery = useQuery({
    queryKey: ["quote", selection],
    queryFn: async ({ signal }) => {
      const q = await postJson<Quote>("/api/checkout/quote", selection, { signal });
      setLastQuote(q);
      return q;
    },
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const quote = quoteQuery.data;

  const place = useMutation({
    mutationFn: () => {
      if (!quote || !eff.methodId || !eff.provider) throw new CheckoutApiError("invalid_request", "Complete the steps above first.", 400);
      const contact = signedIn
        ? undefined
        : { ...(email.trim() ? { email: email.trim() } : {}), ...(phone.trim() ? { phone: phone.trim() } : {}) };
      return postJson<OrderResult>("/api/checkout/place", {
        idempotencyKey,
        paymentProvider: eff.provider,
        deliveryMethodId: eff.methodId,
        deliverySlotId: eff.slotId ?? undefined,
        pickupLocationId: eff.pickupId ?? undefined,
        discountCode: code ?? undefined,
        expectedTotalCents: quote.total_cents,
        addressId: addressId ?? undefined,
        address: addressId ? undefined : addressPayload(address),
        contact,
        customerNote: note.trim() || undefined,
      });
    },
    onSuccess: (order) => {
      notifyCartChanged();
      const qs = `?t=${encodeURIComponent(order.access_token)}`;
      router.push(isOnlinePayment(order.payment_provider) && order.payment_status !== "paid" ? `/checkout/pay/${order.order_id}${qs}` : `/orders/${order.order_id}${qs}`);
    },
    onError: (err) => {
      setNotice(err.message);
      if (err instanceof CheckoutApiError && ["price_changed", "out_of_stock", "slot_full", "delivery_unavailable", "discount_unavailable", "item_unavailable"].includes(err.code)) {
        void quoteQuery.refetch();
      }
    },
  });

  if (quoteQuery.isPending) return <p className="text-muted-foreground" aria-busy="true">Loading checkout…</p>;
  if (quoteQuery.isError && !quote) return <Alert tone="error">{quoteQuery.error.message}</Alert>;
  if (!quote) return null;
  if (quote.items.length === 0) {
    return (
      <div className="space-y-4" data-testid="checkout-empty">
        <p>Your cart is empty.</p>
        <Link href="/" className="underline">Continue shopping</Link>
      </div>
    );
  }

  const fmt = (c: number) => formatMoney(c, quote.currency);
  const method = quote.delivery_method;
  const needsContact = !signedIn && !email.trim() && !phone.trim();
  // Only trust a quote that priced exactly the choices on screen.
  const current = quote.delivery_method_id === eff.methodId;
  const ready =
    current && quote.address_complete && method !== null && quote.slot_ok && quote.pickup_ok && eff.provider !== null && quote.problems.length === 0 && !needsContact;

  return (
    <form
      className="grid gap-8 md:grid-cols-[1fr_20rem]"
      onSubmit={(e) => {
        e.preventDefault();
        setNotice(null);
        place.mutate();
      }}
    >
      <div className="space-y-8">
        {!signedIn && (
          <section aria-labelledby="contact-h" className="space-y-3">
            <h2 id="contact-h" className="text-lg font-medium">Contact</h2>
            <p className="text-sm text-muted-foreground">
              We'll send order updates here. <Link href="/login?next=/checkout" className="underline">Sign in</Link> to use saved addresses.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="email" label="Email">
                <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => { setEmail(e.target.value); }} />
              </Field>
              <Field id="contact-phone" label="Phone (optional)" hint="International format, e.g. +14155550100">
                <Input id="contact-phone" type="tel" autoComplete="tel" value={phone} onChange={(e) => { setPhone(e.target.value); }} />
              </Field>
            </div>
          </section>
        )}

        <section aria-labelledby="address-h" className="space-y-3">
          <h2 id="address-h" className="text-lg font-medium">Delivery address</h2>
          {addresses.length > 0 && (
            <div className="space-y-2">
              {addresses.map((a) => (
                <label key={a.id} className="flex cursor-pointer gap-3 rounded-md border border-border p-3 has-checked:border-primary">
                  <input type="radio" name="address" checked={addressId === a.id} onChange={() => { setAddressId(a.id); }} />
                  <span className="text-sm">
                    <span className="font-medium">{a.label || a.full_name}</span>
                    <span className="block text-muted-foreground">{[a.line1, a.line2, a.city, a.region, a.postal_code, a.country].filter(Boolean).join(", ")}</span>
                  </span>
                </label>
              ))}
              <label className="flex cursor-pointer gap-3 rounded-md border border-border p-3 has-checked:border-primary">
                <input type="radio" name="address" checked={addressId === null} onChange={() => { setAddressId(null); }} />
                <span className="text-sm font-medium">A different address</span>
              </label>
            </div>
          )}
          {addressId === null && (
            <div className="grid gap-3 sm:grid-cols-2">
              {([
                ["fullName", "Full name", "name"],
                ["phone", "Phone for the courier (optional)", "tel"],
                ["line1", "Address", "address-line1"],
                ["line2", "Apartment, suite (optional)", "address-line2"],
                ["city", "City", "address-level2"],
                ["region", "State / region", "address-level1"],
                ["postalCode", "Postal code", "postal-code"],
                ["country", "Country code", "country"],
              ] as const).map(([key, label, ac]) => (
                <Field key={key} id={`addr-${key}`} label={label}>
                  <Input
                    id={`addr-${key}`}
                    autoComplete={ac}
                    value={address[key]}
                    maxLength={key === "country" ? 2 : 200}
                    onChange={(e) => { setAddress((a) => ({ ...a, [key]: key === "country" ? e.target.value.toUpperCase() : e.target.value })); }}
                  />
                </Field>
              ))}
            </div>
          )}
        </section>

        <section aria-labelledby="delivery-h" className="space-y-3">
          <h2 id="delivery-h" className="text-lg font-medium">Delivery</h2>
          {quote.delivery_methods.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="no-delivery">
              {addressId || addressPayload(address) ? "We don't deliver this order to that address. Try another address." : "Enter your address to see delivery options."}
            </p>
          ) : (
            <div className="space-y-2" data-testid="delivery-methods">
              {quote.delivery_methods.map((m) => (
                <div key={m.id} className="rounded-md border border-border p-3 has-[input[name=method]:checked]:border-primary">
                  <label className="flex cursor-pointer items-start gap-3">
                    <input
                      type="radio"
                      name="method"
                      value={m.code}
                      checked={eff.methodId === m.id}
                      onChange={() => { setMethodId(m.id); setSlotId(null); setPickupId(m.pickup_locations.length === 1 ? (m.pickup_locations[0]?.id ?? null) : null); }}
                      data-testid={`method-${m.code}`}
                    />
                    <span className="flex-1 text-sm">
                      <span className="font-medium">{m.name}</span>
                      <span className="block text-muted-foreground">{etaText(m)}</span>
                    </span>
                    <span className="text-sm">{m.fee_cents === 0 ? "Free" : fmt(m.fee_cents)}</span>
                  </label>
                  {eff.methodId === m.id && m.requires_slot && (
                    <fieldset className="mt-3 pl-7">
                      <legend className="mb-2 text-sm font-medium">Time slot</legend>
                      <div className="flex flex-wrap gap-2">
                        {m.slots.map((s) => (
                          <label key={s.id} className="cursor-pointer rounded-md border border-border px-2 py-1 text-sm has-checked:border-primary has-checked:bg-muted">
                            <input type="radio" name="slot" className="sr-only" checked={eff.slotId === s.id} onChange={() => { setSlotId(s.id); }} data-testid="slot" />
                            {new Date(`${s.date}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} {s.start_time}–{s.end_time}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                  {eff.methodId === m.id && m.type === "pickup" && (
                    <fieldset className="mt-3 pl-7">
                      <legend className="mb-2 text-sm font-medium">Pickup location</legend>
                      {m.pickup_locations.map((p) => (
                        <label key={p.id} className="flex cursor-pointer gap-2 text-sm">
                          <input type="radio" name="pickup" checked={eff.pickupId === p.id} onChange={() => { setPickupId(p.id); }} />
                          <span>{p.name}{p.hours ? <span className="text-muted-foreground"> · {formatHours(p.hours)}</span> : null}</span>
                        </label>
                      ))}
                    </fieldset>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section aria-labelledby="payment-h" className="space-y-3">
          <h2 id="payment-h" className="text-lg font-medium">Payment</h2>
          {quote.payment_providers.length === 0 ? (
            <p className="text-sm text-muted-foreground">No payment method is available for this order. Please contact us.</p>
          ) : (
            <div className="flex flex-wrap gap-3" data-testid="payment-providers">
              {quote.payment_providers.map((p) => (
                <label key={p} className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm has-checked:border-primary">
                  <input type="radio" name="provider" value={p} checked={eff.provider === p} onChange={() => { setProvider(p); }} data-testid={`provider-${p}`} />
                  {PROVIDER_LABEL[p]}
                </label>
              ))}
            </div>
          )}
          <Field id="note" label="Note for the store (optional)">
            <textarea id="note" maxLength={1000} value={note} onChange={(e) => { setNote(e.target.value); }} className="min-h-16 w-full rounded-md border border-border bg-background p-2 text-sm" />
          </Field>
        </section>
      </div>

      <aside className="h-fit space-y-4 rounded-md border border-border p-4" aria-labelledby="summary-h" data-testid="order-summary">
        <h2 id="summary-h" className="text-lg font-medium">Order summary</h2>
        <ul className="space-y-2 text-sm">
          {quote.items.map((l) => (
            <li key={l.variant_id} className="flex justify-between gap-2">
              <span>{l.qty} × {l.title}{l.variant_title ? ` (${l.variant_title})` : ""}</span>
              <span>{fmt(l.line_subtotal_cents)}</span>
            </li>
          ))}
        </ul>
        {quote.problems.length > 0 && (
          <Alert tone="error">
            {quote.problems.map((p) => (
              <span key={p.variant_id} className="block">
                {p.title}: {p.code === "out_of_stock" ? `only ${String(p.available ?? 0)} available` : "no longer available"}
              </span>
            ))}
            <Link href="/cart" className="underline">Update your cart</Link>
          </Alert>
        )}

        <div className="space-y-2">
          <label htmlFor="code" className="text-sm font-medium">Discount code</label>
          <div className="flex gap-2">
            <Input id="code" value={codeInput} onChange={(e) => { setCodeInput(e.target.value); }} data-testid="discount-code" />
            <Button type="button" variant="outline" onClick={() => { setCode(codeInput.trim() || null); }}>Apply</Button>
          </div>
          {code && quote.discount_code_status && (
            <p className={`text-xs ${quote.discount_code_status === "applied" ? "text-green-700" : "text-destructive"}`} data-testid="discount-status">
              {DISCOUNT_STATUS_TEXT[quote.discount_code_status]}{" "}
              <button type="button" className="underline" onClick={() => { setCode(null); setCodeInput(""); }}>Remove</button>
            </p>
          )}
        </div>

        <dl className="space-y-1 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd>{fmt(quote.subtotal_cents)}</dd></div>
          {quote.discounts.map((d) => d.amount_cents > 0 && (
            <div key={d.id} className="flex justify-between text-green-700"><dt>{d.code ?? d.title}</dt><dd>−{fmt(d.amount_cents)}</dd></div>
          ))}
          <div className="flex justify-between">
            <dt>Delivery</dt>
            <dd data-testid="shipping">{method ? (quote.shipping_cents === 0 ? "Free" : fmt(quote.shipping_cents)) : "—"}</dd>
          </div>
          <div className="flex justify-between">
            <dt>{quote.tax_mode === "inclusive" ? "Includes tax" : "Tax"}</dt>
            <dd>{fmt(quote.tax_cents)}</dd>
          </div>
          <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
            <dt>Total</dt>
            <dd data-testid="total" aria-live="polite">{fmt(quote.total_cents)}</dd>
          </div>
        </dl>

        {notice && <Alert tone="error">{notice}</Alert>}
        <Button type="submit" className="w-full" disabled={!ready || place.isPending || quoteQuery.isFetching} data-testid="place-order">
          {place.isPending ? "Placing order…" : eff.provider && isOnlinePayment(eff.provider) ? "Continue to payment" : "Place order"}
        </Button>
        {!ready && (
          <p className="text-xs text-muted-foreground">
            {needsContact ? "Add an email or phone number. " : ""}
            {!quote.address_complete ? "Complete your address. " : ""}
            {method && !quote.slot_ok ? "Choose a time slot. " : ""}
            {method && !quote.pickup_ok ? "Choose a pickup location. " : ""}
          </p>
        )}
      </aside>
    </form>
  );
}
