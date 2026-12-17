"use client";

import { canTransitionFulfillment, canTransitionOrder, type FulfillmentStatus, type OrderStatus } from "@ecom/core";
import { Alert, Button, Input } from "@ecom/ui";
import { useState, useTransition } from "react";
import { cancelOrder, updateOrderStatus } from "@/app/actions/orders";
import { humanize } from "@/lib/format";

const FULFIL_LABELS: Partial<Record<FulfillmentStatus, string>> = {
  packed: "Mark packed",
  shipped: "Mark shipped",
  delivered: "Mark delivered",
  ready_for_pickup: "Ready for pickup",
  picked_up: "Picked up",
  unfulfilled: "Unpack",
};

export function OrderActions(p: {
  orderId: string;
  status: string;
  fulfillmentStatus: string;
  deliveryType: string;
  paymentProvider: string;
  paymentStatus: string;
  canEdit: boolean;
  canFulfil: boolean;
  canCancel: boolean;
}) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "success" | "error" | "warning"; text: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const pickup = p.deliveryType === "pickup";
  const active = p.status === "confirmed" || p.status === "processing";

  const fulfilMoves = (Object.keys(FULFIL_LABELS) as FulfillmentStatus[]).filter(
    (to) =>
      p.canFulfil &&
      active &&
      canTransitionFulfillment(p.fulfillmentStatus as FulfillmentStatus, to) &&
      !(pickup && (to === "shipped" || to === "delivered")) &&
      !(!pickup && (to === "ready_for_pickup" || to === "picked_up")),
  );
  const statusMoves = (["confirmed", "processing"] as OrderStatus[]).filter(
    (to) =>
      p.canEdit &&
      canTransitionOrder(p.status as OrderStatus, to) &&
      (to !== "confirmed" || p.paymentProvider === "cod" || ["paid", "authorized"].includes(p.paymentStatus)),
  );

  const run = (field: "status" | "fulfillment_status", to: string) => { start(async () => {
      const r = await updateOrderStatus({ ids: [p.orderId], field, to });
      if (!r.ok) setMessage({ tone: "error", text: r.error });
      else if (r.data.skipped.length) setMessage({ tone: "warning", text: `Not changed: ${humanize(r.data.skipped[0]?.reason)}.` });
      else setMessage({ tone: "success", text: `Updated to ${humanize(to)}.` });
    }); };

  return (
    <div className="flex max-w-md flex-col items-end gap-2 print:hidden">
      <div className="flex flex-wrap justify-end gap-2">
        {statusMoves.map((to) => (
          <Button key={to} size="sm" variant="outline" disabled={pending} onClick={() => { run("status", to); }}>
            Mark {humanize(to).toLowerCase()}
          </Button>
        ))}
        {fulfilMoves.map((to) => (
          <Button key={to} size="sm" variant={to === "unfulfilled" ? "ghost" : "default"} disabled={pending} onClick={() => { run("fulfillment_status", to); }}>
            {FULFIL_LABELS[to]}
          </Button>
        ))}
        {p.canCancel && !cancelling && (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => { setCancelling(true); }}>
            Cancel order
          </Button>
        )}
      </div>
      {cancelling && (
        <form
          className="flex w-full items-end gap-2 rounded-md border border-border p-2"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await cancelOrder({ orderId: p.orderId, reason });
              setMessage(r.ok ? { tone: "success", text: r.message ?? "Cancelled." } : { tone: "error", text: r.error });
              if (r.ok) setCancelling(false);
            });
          }}
        >
          <label className="flex flex-1 flex-col gap-1 text-xs">
            Reason (shown on the order timeline)
            <Input value={reason} onChange={(e) => { setReason(e.target.value); }} maxLength={500} placeholder="Customer request" />
          </label>
          <Button type="submit" size="sm" variant="destructive" disabled={pending}>Confirm cancel</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => { setCancelling(false); }}>Keep</Button>
        </form>
      )}
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
    </div>
  );
}
