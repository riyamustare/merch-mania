"use client";

import { Alert, Button, Input } from "@ecom/ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { createManualOrder, quoteManualOrder, type ManualQuote } from "@/app/actions/orders";
import { adminErrorMessage } from "@/lib/admin-errors";
import { formatMoney } from "@/lib/format";

interface CustomerHit { id: string; full_name: string | null; email: string | null; phone: string | null; status: string }
interface VariantHit { variant_id: string; sku: string; product_title: string; variant_title: string; available: number }
interface Line { variant_id: string; label: string; qty: number }

function useSearch<T>(url: string, q: string, enabled: boolean): T[] {
  const [hits, setHits] = useState<T[]>([]);
  useEffect(() => {
    if (!enabled || q.trim().length < 2) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`${url}?q=${encodeURIComponent(q.trim())}&limit=8`, { signal: ctl.signal })
        .then((r) => (r.ok ? (r.json() as Promise<{ rows: T[] }>) : { rows: [] }))
        .then((d) => { setHits(d.rows); })
        .catch(() => undefined);
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [url, q, enabled]);
  return enabled && q.trim().length >= 2 ? hits : [];
}

const ADDRESS_FIELDS: [string, string][] = [
  ["fullName", "Full name"], ["line1", "Address line 1"], ["line2", "Address line 2"], ["city", "City"],
  ["region", "Region / state"], ["postalCode", "Postal code"], ["country", "Country (2-letter)"], ["phone", "Phone"],
];

export function ManualOrderForm({ methods, currency, cardProvider, canSearchStock }: { methods: { id: string; name: string; type: string }[]; currency: string; cardProvider: "stripe" | "razorpay"; canSearchStock: boolean }) {
  const router = useRouter();
  const [customerQ, setCustomerQ] = useState("");
  const [customer, setCustomer] = useState<CustomerHit | null>(null);
  const [contact, setContact] = useState({ email: "", phone: "" });
  const [itemQ, setItemQ] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [address, setAddress] = useState<Record<string, string>>({ country: "US" });
  const [methodId, setMethodId] = useState(methods[0]?.id ?? "");
  const [slotId, setSlotId] = useState("");
  const [pickupId, setPickupId] = useState("");
  // Online payment uses whichever gateway the store has switched on.
  const [provider, setProvider] = useState<"cod" | "stripe" | "razorpay">("cod");
  const [discount, setDiscount] = useState("");
  const [note, setNote] = useState("");
  // A preview is only valid for the inputs it was made from: any change drops it.
  const [quoted, setQuoted] = useState<{ sig: string; quote: ManualQuote } | null>(null);
  const sig = JSON.stringify([customer?.id ?? null, lines, address, methodId, provider, discount]);
  const quote = quoted?.sig === sig ? quoted.quote : null;
  const setQuote = (q: ManualQuote | null) => { setQuoted(q ? { sig, quote: q } : null); };
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [pending, start] = useTransition();

  const customers = useSearch<CustomerHit>("/api/customers", customerQ, !customer);
  const variants = useSearch<VariantHit>("/api/inventory", itemQ, canSearchStock);
  const quotedMethod = quote?.delivery_methods.find((m) => m.id === methodId);

  const payload = () => ({
    ...(customer ? { profileId: customer.id } : {}),
    contactEmail: contact.email,
    contactPhone: contact.phone,
    items: lines.map((l) => ({ variant_id: l.variant_id, qty: l.qty })),
    address,
    methodId,
    slotId,
    pickupLocationId: pickupId,
    provider,
    discountCode: discount,
    note,
    idempotencyKey: key,
    ...(quote ? { expectedTotalCents: quote.total_cents } : {}),
  });


  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          if (!quote) {
            const r = await quoteManualOrder(payload());
            if (!r.ok) { setError(r.error); return; }
            setQuote(r.data);
            const m = r.data.delivery_methods.find((x) => x.id === methodId);
            if (m?.slots?.[0] && !slotId) setSlotId(m.slots[0].id);
            if (m?.pickup_locations?.[0] && !pickupId) setPickupId(m.pickup_locations[0].id);
            return;
          }
          const r = await createManualOrder(payload());
          if (!r.ok) {
            setError(r.error);
            if (r.code === "price_changed") setQuote(null);
            return;
          }
          router.push(`/orders/${r.data.orderId}`);
        });
      }}
    >
      <fieldset className="space-y-2 rounded-md border border-border p-4">
        <legend className="px-1 text-sm font-medium">Customer</legend>
        {customer ? (
          <p className="flex items-center justify-between text-sm" data-testid="selected-customer">
            <span>{customer.full_name || customer.email} · {customer.email ?? customer.phone}{customer.status === "blocked" ? " · blocked" : ""}</span>
            <Button size="sm" variant="ghost" onClick={() => { setCustomer(null); }}>Change</Button>
          </p>
        ) : (
          <>
            <Input aria-label="Find customer" placeholder="Search by name, email or phone" value={customerQ} onChange={(e) => { setCustomerQ(e.target.value); }} />
            {customers.length > 0 && (
              <ul className="divide-y divide-border rounded-md border border-border text-sm">
                {customers.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="w-full px-3 py-2 text-left hover:bg-muted" onClick={() => { setCustomer(c); }}>
                      {c.full_name || "—"} · {c.email ?? c.phone}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">Or a guest order with contact details:</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input aria-label="Guest email" placeholder="Email" value={contact.email} onChange={(e) => { setContact({ ...contact, email: e.target.value }); }} />
              <Input aria-label="Guest phone" placeholder="Phone, e.g. +14155550100" value={contact.phone} onChange={(e) => { setContact({ ...contact, phone: e.target.value }); }} />
            </div>
          </>
        )}
      </fieldset>

      <fieldset className="space-y-2 rounded-md border border-border p-4">
        <legend className="px-1 text-sm font-medium">Items</legend>
        {canSearchStock ? (
          <Input aria-label="Find product" placeholder="Search SKU or product" value={itemQ} onChange={(e) => { setItemQ(e.target.value); }} />
        ) : (
          <p className="text-xs text-muted-foreground">Product search needs inventory.read.</p>
        )}
        {variants.length > 0 && (
          <ul className="divide-y divide-border rounded-md border border-border text-sm">
            {variants.map((v) => (
              <li key={v.variant_id}>
                <button
                  type="button"
                  className="flex w-full justify-between px-3 py-2 text-left hover:bg-muted"
                  onClick={() => {
                    setLines((ls) => (ls.some((l) => l.variant_id === v.variant_id) ? ls : [...ls, { variant_id: v.variant_id, label: `${v.product_title}${v.variant_title ? ` · ${v.variant_title}` : ""} (${v.sku})`, qty: 1 }]));
                    setItemQ("");
                  }}
                >
                  <span>{v.product_title}{v.variant_title ? ` · ${v.variant_title}` : ""} <span className="font-mono text-xs">{v.sku}</span></span>
                  <span className="text-muted-foreground">{v.available} available</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <ul className="space-y-1 text-sm">
          {lines.map((l) => (
            <li key={l.variant_id} className="flex items-center justify-between gap-2">
              <span>{l.label}</span>
              <span className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={999}
                  aria-label={`Quantity for ${l.label}`}
                  value={l.qty}
                  onChange={(e) => { setLines((ls) => ls.map((x) => (x.variant_id === l.variant_id ? { ...x, qty: Math.max(1, Math.min(999, Number(e.target.value) || 1)) } : x))); }}
                  className="h-8 w-16 rounded border border-border bg-background px-2 text-right"
                />
                <Button size="sm" variant="ghost" onClick={() => { setLines((ls) => ls.filter((x) => x.variant_id !== l.variant_id)); }}>Remove</Button>
              </span>
            </li>
          ))}
        </ul>
      </fieldset>

      <fieldset className="grid gap-2 rounded-md border border-border p-4 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium">Delivery address</legend>
        {ADDRESS_FIELDS.map(([name, label]) => (
          <label key={name} className="flex flex-col gap-1 text-xs font-medium">
            {label}
            <Input name={name} value={address[name] ?? ""} onChange={(e) => { setAddress({ ...address, [name]: e.target.value }); }} className="h-9" />
          </label>
        ))}
      </fieldset>

      <fieldset className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium">Delivery and payment</legend>
        <label className="flex flex-col gap-1 text-xs font-medium">
          Delivery method
          <select value={methodId} onChange={(e) => { setMethodId(e.target.value); }} className="h-9 rounded-md border border-border bg-background px-2 text-sm">
            {methods.map((m) => {
              const q = quote?.delivery_methods.find((x) => x.id === m.id);
              return (
                <option key={m.id} value={m.id} disabled={!!quote && !q}>
                  {m.name}{q ? ` · ${formatMoney(q.fee_cents, currency)}` : quote ? " · not available" : ""}
                </option>
              );
            })}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium">
          Payment
          <select value={provider} onChange={(e) => { setProvider(e.target.value as "cod" | "stripe" | "razorpay"); }} className="h-9 rounded-md border border-border bg-background px-2 text-sm">
            <option value="cod">Cash on delivery</option>
            <option value={cardProvider}>{cardProvider === "razorpay" ? "Card / UPI via Razorpay (send pay link)" : "Card via Stripe (send pay link)"}</option>
          </select>
        </label>
        {quotedMethod?.slots && quotedMethod.slots.length > 0 && (
          <label className="flex flex-col gap-1 text-xs font-medium">
            Slot
            <select value={slotId} onChange={(e) => { setSlotId(e.target.value); }} className="h-9 rounded-md border border-border bg-background px-2 text-sm">
              {quotedMethod.slots.map((s) => <option key={s.id} value={s.id}>{s.date} {s.start_time.slice(0, 5)}–{s.end_time.slice(0, 5)} ({s.remaining} left)</option>)}
            </select>
          </label>
        )}
        {quotedMethod?.pickup_locations && quotedMethod.pickup_locations.length > 0 && (
          <label className="flex flex-col gap-1 text-xs font-medium">
            Pickup location
            <select value={pickupId} onChange={(e) => { setPickupId(e.target.value); }} className="h-9 rounded-md border border-border bg-background px-2 text-sm">
              {quotedMethod.pickup_locations.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1 text-xs font-medium">
          Discount code
          <Input value={discount} onChange={(e) => { setDiscount(e.target.value); }} className="h-9" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium">
          Note on the order
          <Input value={note} onChange={(e) => { setNote(e.target.value); }} maxLength={1000} className="h-9" />
        </label>
      </fieldset>

      {quote && (
        <section className="space-y-1 rounded-md border border-border p-4 text-sm" data-testid="manual-quote">
          {quote.problems.length > 0 && <Alert tone="warning">{quote.problems.map((p) => adminErrorMessage(p.code)).join(" ")}</Alert>}
          {quote.payment_providers.includes(provider) ? null : <Alert tone="warning">{adminErrorMessage("payment_unavailable")}</Alert>}
          <p className="flex justify-between"><span>Subtotal</span><span>{formatMoney(quote.subtotal_cents, quote.currency)}</span></p>
          {quote.discount_cents > 0 && <p className="flex justify-between"><span>Discounts</span><span>−{formatMoney(quote.discount_cents, quote.currency)}</span></p>}
          <p className="flex justify-between"><span>Delivery</span><span>{formatMoney(quote.shipping_fee_cents, quote.currency)}</span></p>
          <p className="flex justify-between"><span>Tax</span><span>{formatMoney(quote.tax_cents, quote.currency)}</span></p>
          <p className="flex justify-between font-semibold"><span>Total</span><span>{formatMoney(quote.total_cents, quote.currency)}</span></p>
        </section>
      )}

      {error && <Alert tone="error">{error}</Alert>}
      <Button type="submit" disabled={pending || lines.length === 0}>
        {pending ? "Working…" : quote ? `Place order · ${formatMoney(quote.total_cents, quote.currency)}` : "Preview total"}
      </Button>
    </form>
  );
}
