"use client";

import { Alert, Button, Input } from "@ecom/ui";
import { useMemo, useState, useTransition } from "react";
import { createRefund, retryRefund } from "@/app/actions/orders";
import { badgeClass, formatDateTime, formatMoney, humanize } from "@/lib/format";
import type { OrderItem, Refund } from "./types";

/** Partial and full refunds: by item (amount suggested from the items) or by amount. */
export function RefundPanel({
  orderId,
  currency,
  items,
  refunds,
  refundableCents,
  canRefund,
  timezone,
}: {
  orderId: string;
  currency: string;
  items: OrderItem[];
  refunds: Refund[];
  refundableCents: number;
  canRefund: boolean;
  timezone: string;
}) {
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [restock, setRestock] = useState(true);
  // One key per refund attempt: a double click or a retried request replays
  // the same refund instead of paying out twice.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const money = (c: number) => formatMoney(c, currency);

  const itemsCents = useMemo(
    () =>
      items.reduce((sum, i) => {
        const q = qty[i.id] ?? 0;
        if (!q) return sum;
        const perUnit = (i.unit_price_cents * i.qty - i.discount_cents) / i.qty;
        return sum + Math.round(perUnit * q);
      }, 0),
    [items, qty],
  );
  const amountCents = amount === "" ? Math.min(itemsCents, refundableCents) : Math.round(Number(amount) * 100);

  return (
    <section className="space-y-3 rounded-md border border-border p-4" aria-labelledby="refunds-heading">
      <div className="flex items-center justify-between">
        <h2 id="refunds-heading" className="text-sm font-medium">Refunds</h2>
        {canRefund && !open && (
          <Button size="sm" variant="outline" onClick={() => { setOpen(true); }}>Refund</Button>
        )}
      </div>

      {refunds.length > 0 && (
        <ul className="space-y-2 text-sm" data-testid="refund-list">
          {refunds.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="tabular-nums">{money(r.amount_cents)}</span> · {r.reason}
                {r.items.length > 0 && <span className="text-muted-foreground"> · {r.items.map((i) => `${i.qty}× ${i.sku}`).join(", ")}</span>}
                <span className="text-xs text-muted-foreground"> · {formatDateTime(r.created_at, timezone)}{r.created_by_email ? ` by ${r.created_by_email}` : ""}</span>
              </span>
              <span className="flex items-center gap-2">
                <span className={badgeClass(r.status)}>{humanize(r.status)}</span>
                {r.status === "pending" && canRefund && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => { start(async () => {
                        const res = await retryRefund({ orderId, refundId: r.id });
                        setMessage(res.ok ? { tone: "success", text: res.message ?? "Refund issued." } : { tone: "error", text: res.error });
                      }); }
                    }
                  >
                    Retry
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <form
          className="space-y-3 border-t border-border pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const res = await createRefund({
                orderId,
                amountCents,
                reason,
                idempotencyKey: key,
                restock,
                items: Object.entries(qty).filter(([, q]) => q > 0).map(([order_item_id, q]) => ({ order_item_id, qty: q })),
              });
              if (res.ok) {
                setMessage({ tone: "success", text: res.message ?? "Refund recorded." });
                setOpen(false);
                setQty({});
                setAmount("");
                setReason("");
                setKey(crypto.randomUUID());
              } else {
                setMessage({ tone: "error", text: res.error });
                // A provider failure leaves a pending refund under this key; a new attempt gets a new key.
                if (res.code === "provider_declined") setKey(crypto.randomUUID());
              }
            });
          }}
        >
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 font-medium">Item</th>
                <th className="py-1 text-right font-medium">Refundable</th>
                <th className="py-1 text-right font-medium">Refund qty</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => {
                const left = i.qty - i.refunded_qty;
                return (
                  <tr key={i.id} className="border-t border-border">
                    <td className="py-1">{i.title}{i.variant_title ? ` · ${i.variant_title}` : ""}</td>
                    <td className="py-1 text-right tabular-nums">{left}</td>
                    <td className="py-1 text-right">
                      <input
                        type="number"
                        min={0}
                        max={left}
                        disabled={left === 0}
                        aria-label={`Refund quantity for ${i.title}`}
                        value={qty[i.id] ?? 0}
                        onChange={(e) => { setQty({ ...qty, [i.id]: Math.max(0, Math.min(left, Number(e.target.value) || 0)) }); }}
                        className="h-8 w-16 rounded border border-border bg-background px-2 text-right"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium">
              Amount ({currency}) · up to {money(refundableCents)}
              <Input
                name="amount"
                inputMode="decimal"
                placeholder={(Math.min(itemsCents, refundableCents) / 100).toFixed(2)}
                value={amount}
                onChange={(e) => { setAmount(e.target.value); }}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium">
              Reason
              <Input name="reason" required maxLength={500} value={reason} onChange={(e) => { setReason(e.target.value); }} />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={restock} onChange={(e) => { setRestock(e.target.checked); }} />
            Put shipped items back in stock (unshipped items are always released)
          </label>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={pending || !(amountCents > 0) || amountCents > refundableCents || !reason.trim()}>
              {pending ? "Refunding…" : `Refund ${money(Number.isFinite(amountCents) ? amountCents : 0)}`}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); }}>Cancel</Button>
          </div>
        </form>
      )}
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
    </section>
  );
}
