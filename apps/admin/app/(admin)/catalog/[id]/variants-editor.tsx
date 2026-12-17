"use client";

import { Alert, Button, Input } from "@ecom/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveVariant } from "@/app/actions/catalog";
import { formText } from "@/lib/form-data";

export interface VariantRow {
  id: string;
  sku: string;
  title: string;
  price_cents: number;
  compare_at_cents: number | null;
  weight_g: number;
  is_active: boolean;
  available: number;
}

const toCents = (v: FormDataEntryValue | null) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s === "" ? null : Math.round(Number(s) * 100);
};

function VariantForm({ productId, variant, onDone, readOnly }: { productId: string; variant?: VariantRow; onDone: () => void; readOnly: boolean }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      className="grid items-end gap-2 sm:grid-cols-[8rem_1fr_6rem_6rem_5rem_auto_auto]"
      aria-label={variant ? `Variant ${variant.sku}` : "New variant"}
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const input = {
          ...(variant ? { id: variant.id } : { product_id: productId }),
          sku: formText(fd, "sku"),
          title: formText(fd, "title"),
          price_cents: toCents(fd.get("price")),
          compare_at_cents: toCents(fd.get("compare_at")),
          weight_g: Number(fd.get("weight_g") || 0),
          is_active: fd.get("is_active") === "on",
        };
        start(async () => {
          const r = await saveVariant(input);
          setErr(r.ok ? null : r.error);
          if (r.ok) onDone();
        });
      }}
    >
      <fieldset disabled={readOnly || pending} className="contents">
        <label className="flex flex-col gap-1 text-xs font-medium">SKU<Input name="sku" required defaultValue={variant?.sku} className="h-9 font-mono uppercase" /></label>
        <label className="flex flex-col gap-1 text-xs font-medium">Option title<Input name="title" defaultValue={variant?.title} placeholder="e.g. Large / Blue" className="h-9" /></label>
        <label className="flex flex-col gap-1 text-xs font-medium">Price<Input name="price" type="number" step="0.01" min="0" required defaultValue={variant ? (variant.price_cents / 100).toFixed(2) : ""} className="h-9" /></label>
        <label className="flex flex-col gap-1 text-xs font-medium">Compare at<Input name="compare_at" type="number" step="0.01" min="0" defaultValue={variant?.compare_at_cents != null ? (variant.compare_at_cents / 100).toFixed(2) : ""} className="h-9" /></label>
        <label className="flex flex-col gap-1 text-xs font-medium">Weight g<Input name="weight_g" type="number" min="0" step="1" defaultValue={variant?.weight_g ?? 0} className="h-9" /></label>
        <label className="flex items-center gap-1 pb-2 text-xs font-medium"><input type="checkbox" name="is_active" defaultChecked={variant?.is_active ?? true} />Active</label>
        {!readOnly && <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : variant ? "Save" : "Add"}</Button>}
      </fieldset>
      {err && <div className="sm:col-span-7"><Alert tone="error">{err}</Alert></div>}
    </form>
  );
}

export function VariantsEditor({ productId, variants, canWrite, canSeeStock }: { productId: string; variants: VariantRow[]; canWrite: boolean; canSeeStock: boolean }) {
  const router = useRouter();
  const [adding, setAdding] = useState(variants.length === 0);
  const refresh = () => { router.refresh(); };
  return (
    <div className="space-y-3" data-testid="variants">
      {variants.map((v) => (
        <div key={v.id} className="space-y-1 border-b border-border pb-3 last:border-0">
          <VariantForm productId={productId} variant={v} onDone={refresh} readOnly={!canWrite} />
          {canSeeStock && (
            <p className="text-xs text-muted-foreground">
              {v.available} available · <Link className="hover:underline" href={`/inventory/${v.id}`}>stock & history</Link>
            </p>
          )}
        </div>
      ))}
      {canWrite &&
        (adding ? (
          <div className="rounded-md border border-dashed border-border p-3">
            <VariantForm
              productId={productId}
              readOnly={false}
              onDone={() => {
                setAdding(false);
                refresh();
              }}
            />
          </div>
        ) : (
          <Button size="sm" variant="outline" onClick={() => { setAdding(true); }}>Add variant</Button>
        ))}
    </div>
  );
}
