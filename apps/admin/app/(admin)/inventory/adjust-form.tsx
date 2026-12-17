"use client";

import { STOCK_REASON_CODES } from "@ecom/validation";
import { Alert, Button, Input } from "@ecom/ui";
import { useState } from "react";
import { humanize } from "@/lib/format";
import { formText } from "@/lib/form-data";

export interface AdjustInput {
  variantId: string;
  locationId: string;
  mode: "delta" | "set";
  qty: number;
  reasonCode: (typeof STOCK_REASON_CODES)[number];
  reason: string;
}

/** Stock adjustment form: add/remove units, or set the counted amount. A reason is required. */
export function AdjustForm({
  variantId,
  locations,
  onSubmit,
  pending,
  error,
}: {
  variantId: string;
  locations: { id: string; name: string }[];
  onSubmit: (input: AdjustInput) => void;
  pending: boolean;
  error?: string | null;
}) {
  const [mode, setMode] = useState<"delta" | "set">("delta");
  return (
    <form
      className="grid gap-2 sm:grid-cols-[repeat(5,auto)] sm:items-end"
      aria-label="Adjust stock"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        onSubmit({
          variantId,
          locationId: formText(fd, "locationId"),
          mode,
          qty: Number(fd.get("qty")),
          reasonCode: formText(fd, "reasonCode") as AdjustInput["reasonCode"],
          reason: formText(fd, "reason"),
        });
      }}
    >
      <label className="flex flex-col gap-1 text-xs font-medium">
        Location
        <select name="locationId" className="h-9 rounded-md border border-border bg-background px-2 text-sm">
          {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        <span className="flex gap-2">
          <button type="button" className={mode === "delta" ? "underline" : "text-muted-foreground"} onClick={() => { setMode("delta"); }}>Add / remove</button>
          <button type="button" className={mode === "set" ? "underline" : "text-muted-foreground"} onClick={() => { setMode("set"); }}>Set count</button>
        </span>
        <Input name="qty" type="number" required step={1} min={mode === "set" ? 0 : undefined} placeholder={mode === "delta" ? "e.g. 10 or -2" : "Counted"} className="h-9 w-28" />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        Reason
        <select name="reasonCode" defaultValue="received" className="h-9 rounded-md border border-border bg-background px-2 text-sm">
          {STOCK_REASON_CODES.filter((c) => c !== "import").map((c) => <option key={c} value={c}>{humanize(c)}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        Note
        <Input name="reason" required maxLength={500} placeholder="PO 1234, stock count…" className="h-9" />
      </label>
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : "Adjust"}</Button>
      {error && <div className="sm:col-span-5"><Alert tone="error">{error}</Alert></div>}
    </form>
  );
}
