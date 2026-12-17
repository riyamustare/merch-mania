"use client";

import { Button } from "@ecom/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { addOrderNote } from "@/app/actions/orders";
import { formatDateTime, formatMoney, humanize } from "@/lib/format";
import type { OrderEvent } from "./types";

function describe(e: OrderEvent, currency: string): string {
  const p = e.payload as Record<string, string | number | undefined>;
  switch (e.type) {
    case "order.placed":
      return `Order placed${p.channel === "admin" ? " by staff (phone order)" : ""} · ${formatMoney(Number(p.total_cents ?? 0), currency)} · ${p.delivery_method ?? ""}`;
    case "order.status_changed":
    case "order.fulfillment_changed":
      return `${humanize(String(p.from))} → ${humanize(String(p.to))}`;
    case "order.cancelled":
      return `Cancelled${p.reason ? `: ${String(p.reason)}` : ""}`;
    case "refund.requested":
      return `Refund requested · ${formatMoney(Number(p.amount_cents ?? 0), currency)}${p.reason ? ` · ${String(p.reason)}` : ""}`;
    case "refund.succeeded":
      return `Refunded ${formatMoney(Number(p.amount_cents ?? 0), currency)}`;
    case "refund.failed":
      return `Refund of ${formatMoney(Number(p.amount_cents ?? 0), currency)} failed`;
    case "payment.collected":
      return `Payment collected · ${formatMoney(Number(p.amount_cents ?? 0), currency)}`;
    case "order.delivery_changed":
      return `Delivery changed: ${String(p.from ?? "—")} → ${String(p.to ?? "—")}`;
    case "order.address_changed":
      return `${humanize(String(p.kind))} address changed`;
    case "note.added":
      return String(p.note ?? "");
    default:
      return humanize(e.type);
  }
}

/** Full order timeline from order_events; internal notes are added optimistically. */
export function Timeline({ orderId, events, canNote, timezone, currency }: { orderId: string; events: OrderEvent[]; canNote: boolean; timezone: string; currency: string }) {
  const [note, setNote] = useState("");
  const add = useMutation({
    mutationFn: async (text: string) => {
      const r = await addOrderNote({ orderId, note: text });
      if (!r.ok) throw new Error(r.error);
    },
    onSuccess: () => { setNote(""); },
  });
  // While the note is saving it shows in the timeline (variables of the pending mutation).
  const shown: (OrderEvent & { optimistic?: boolean })[] = add.isPending && add.variables
    ? [...events, { id: "optimistic", type: "note.added", payload: { note: add.variables }, is_public: false, actor_email: "you", created_at: new Date().toISOString(), optimistic: true }]
    : events;

  return (
    <section className="space-y-3 rounded-md border border-border p-4" aria-labelledby="timeline-heading">
      <h2 id="timeline-heading" className="text-sm font-medium">Timeline</h2>
      <ol className="space-y-3 border-l border-border pl-4 text-sm" data-testid="timeline">
        {shown.map((e) => (
          <li key={e.id} className={e.optimistic ? "opacity-60" : undefined}>
            <p className={e.type === "note.added" ? "rounded bg-amber-50 p-2 text-amber-950" : undefined}>
              {e.type === "note.added" && <span className="mr-1 text-xs font-medium">Internal note:</span>}
              {describe(e, currency)}
            </p>
            <p className="text-xs text-muted-foreground">
              {formatDateTime(e.created_at, timezone)}
              {e.actor_email ? ` · ${e.actor_email}` : ""}
              {e.is_public ? " · visible to customer" : ""}
            </p>
          </li>
        ))}
      </ol>
      {canNote && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) add.mutate(note.trim());
          }}
        >
          <label htmlFor="note" className="text-xs font-medium">Internal note (staff only)</label>
          <textarea
            id="note"
            value={note}
            onChange={(e) => { setNote(e.target.value); }}
            maxLength={2000}
            rows={2}
            className="w-full rounded-md border border-border bg-background p-2 text-sm"
          />
          <div className="flex items-center gap-3">
            <Button type="submit" size="sm" disabled={add.isPending || !note.trim()}>Add note</Button>
            {add.isError && <span role="alert" className="text-xs text-destructive">{add.error.message}</span>}
          </div>
        </form>
      )}
    </section>
  );
}
