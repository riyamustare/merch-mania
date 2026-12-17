"use client";

import { Alert, Button, Input } from "@ecom/ui";
import { useState, useTransition } from "react";
import { updateOrderAddress, updateOrderDelivery } from "@/app/actions/orders";
import type { Address } from "./types";
import { formText } from "@/lib/form-data";

export function EditAddress({ orderId, kind, address }: { orderId: string; kind: "shipping" | "billing"; address: Address | null }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const fields: [keyof Address, string, string][] = [
    ["full_name", "fullName", "Full name"],
    ["line1", "line1", "Address line 1"],
    ["line2", "line2", "Address line 2"],
    ["city", "city", "City"],
    ["region", "region", "Region / state"],
    ["postal_code", "postalCode", "Postal code"],
    ["country", "country", "Country (2-letter)"],
    ["phone", "phone", "Phone (+country code)"],
  ];
  return (
    <details className="text-sm">
      <summary className="cursor-pointer underline">Edit {kind} address</summary>
      <form
        className="mt-2 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const a: Record<string, string> = {};
          for (const [, name] of fields) a[name] = formText(fd, name);
          start(async () => {
            const r = await updateOrderAddress({ orderId, kind, address: a });
            setMessage(r.ok ? { tone: "success", text: r.message ?? "Saved." } : { tone: "error", text: r.error });
          });
        }}
      >
        {fields.map(([key, name, label]) => (
          <label key={name} className="flex flex-col gap-1 text-xs font-medium">
            {label}
            <Input name={name} defaultValue={address?.[key] ?? ""} className="h-9" />
          </label>
        ))}
        <Button type="submit" size="sm" disabled={pending}>Save address</Button>
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
      </form>
    </details>
  );
}

export function EditDelivery({
  orderId,
  currentMethodId,
  options,
}: {
  orderId: string;
  currentMethodId: string | null;
  options: {
    methods: { id: string; name: string; type: string }[];
    pickups: { id: string; name: string; method_id: string | null }[];
    slots: { id: string; method_id: string; date: string; start_time: string; end_time: string }[];
  };
}) {
  const [methodId, setMethodId] = useState(currentMethodId ?? "");
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const method = options.methods.find((m) => m.id === methodId);
  const pickups = options.pickups.filter((p) => !p.method_id || p.method_id === methodId);
  const slots = options.slots.filter((s) => s.method_id === methodId);

  return (
    <details className="text-sm">
      <summary className="cursor-pointer underline">Change delivery method</summary>
      <form
        className="mt-2 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          start(async () => {
            const r = await updateOrderDelivery({
              orderId,
              methodId,
              slotId: formText(fd, "slotId"),
              pickupLocationId: formText(fd, "pickupLocationId"),
            });
            setMessage(r.ok ? { tone: "success", text: r.message ?? "Saved." } : { tone: "error", text: r.error });
          });
        }}
      >
        <label className="flex flex-col gap-1 text-xs font-medium">
          Method
          <select value={methodId} onChange={(e) => { setMethodId(e.target.value); }} className="h-9 rounded-md border border-border bg-background px-2">
            {options.methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        {method?.type === "pickup" && (
          <label className="flex flex-col gap-1 text-xs font-medium">
            Pickup location
            <select name="pickupLocationId" className="h-9 rounded-md border border-border bg-background px-2">
              {pickups.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        {method?.type === "scheduled" && (
          <label className="flex flex-col gap-1 text-xs font-medium">
            Slot
            <select name="slotId" className="h-9 rounded-md border border-border bg-background px-2">
              {slots.map((s) => <option key={s.id} value={s.id}>{s.date} {s.start_time.slice(0, 5)}–{s.end_time.slice(0, 5)}</option>)}
            </select>
          </label>
        )}
        <p className="text-xs text-muted-foreground">The order total doesn't change. Refund or note any fee difference.</p>
        <Button type="submit" size="sm" disabled={pending}>Save delivery</Button>
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
      </form>
    </details>
  );
}
