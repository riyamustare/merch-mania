"use client";

import { Alert, Button } from "@ecom/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { adjustStock } from "@/app/actions/inventory";
import { DataTable, type Column, type ListData } from "@/components/data-table";
import { ListFilters } from "@/components/list-filters";
import { badgeClass, humanize } from "@/lib/format";
import { AdjustForm, type AdjustInput } from "./adjust-form";

interface StockRow {
  variant_id: string;
  sku: string;
  variant_title: string;
  product_title: string;
  product_status: string;
  is_active: boolean;
  on_hand: number;
  reserved: number;
  available: number;
  levels: { location_id: string; on_hand: number; reserved: number }[];
}

export function InventoryList({ locations, canAdjust }: { locations: { id: string; name: string; code: string; is_active: boolean }[]; canAdjust: boolean }) {
  const sp = useSearchParams();
  const params = useMemo(() => new URLSearchParams(sp), [sp]);
  const qc = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const active = locations.filter((l) => l.is_active);

  // Optimistic: the row's numbers change at once; the server's answer (or a
  // rollback on error) follows.
  const adjust = useMutation({
    mutationFn: async (input: AdjustInput) => {
      const r = await adjustStock(input);
      if (!r.ok) throw new Error(r.error);
      return r;
    },
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: ["inventory"] });
      const snapshot = qc.getQueriesData<ListData<StockRow>>({ queryKey: ["inventory"] });
      qc.setQueriesData<ListData<StockRow>>({ queryKey: ["inventory"] }, (old) =>
        old && {
          ...old,
          pages: old.pages.map((p) => ({
            ...p,
            rows: p.rows.map((r) => {
              if (r.variant_id !== input.variantId) return r;
              const level = r.levels.find((l) => l.location_id === input.locationId) ?? { location_id: input.locationId, on_hand: 0, reserved: 0 };
              const delta = input.mode === "delta" ? input.qty : input.qty - level.on_hand;
              const levels = [...r.levels.filter((l) => l.location_id !== input.locationId), { ...level, on_hand: level.on_hand + delta }];
              return { ...r, levels, on_hand: r.on_hand + delta, available: r.available + delta };
            }),
          })),
        },
      );
      return { snapshot };
    },
    onError: (_e, _v, ctx) => {
      for (const [key, data] of ctx?.snapshot ?? []) qc.setQueryData(key, data);
    },
    onSuccess: (r) => {
      setNotice(r.message ?? "Saved.");
      setEditing(null);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["inventory"] }),
  });

  const columns = useMemo<Column<StockRow>[]>(
    () => [
      { id: "sku", header: "SKU", cell: (r) => <Link href={`/inventory/${r.variant_id}`} className="font-mono text-xs hover:underline">{r.sku}</Link> },
      {
        id: "product",
        header: "Product",
        cell: (r) => (
          <span className="block max-w-72 truncate">
            {r.product_title}{r.variant_title ? <span className="text-muted-foreground"> · {r.variant_title}</span> : null}
            {r.product_status !== "active" && <span className={`ml-2 ${badgeClass(r.product_status)}`}>{humanize(r.product_status)}</span>}
          </span>
        ),
      },
      ...locations.map<Column<StockRow>>((l) => ({
        id: `loc-${l.id}`,
        header: l.code,
        className: "text-right",
        cell: (r) => {
          const lv = r.levels.find((x) => x.location_id === l.id);
          return <span className="tabular-nums" title={lv ? `${lv.reserved} reserved` : undefined}>{lv?.on_hand ?? 0}</span>;
        },
      })),
      { id: "reserved", header: "Reserved", className: "text-right", cell: (r) => <span className="tabular-nums text-muted-foreground">{r.reserved}</span> },
      {
        id: "available",
        header: "Available",
        className: "text-right",
        cell: (r) => <span className={`tabular-nums font-medium ${r.available <= 0 ? "text-destructive" : ""}`}>{r.available}</span>,
      },
      ...(canAdjust
        ? [{
            id: "adjust",
            header: "",
            cell: (r: StockRow) => (
              <Button size="sm" variant="ghost" onClick={() => { setEditing(editing === r.variant_id ? null : r.variant_id); }}>
                Adjust
              </Button>
            ),
          }]
        : []),
    ],
    [locations, canAdjust, editing],
  );

  const editingRow = editing;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Inventory</h1>
      <ListFilters
        fields={[
          { name: "q", label: "Search", placeholder: "SKU or product" },
          { name: "stock", label: "Stock", type: "select", options: [{ value: "low", label: "Low stock" }, { value: "out", label: "Sold out" }] },
          { name: "location_id", label: "Location", type: "select", options: locations.map((l) => ({ value: l.id, label: l.name })) },
        ]}
      />
      {notice && <Alert tone="success">{notice}</Alert>}
      {editingRow && (
        <div className="rounded-md border border-border p-3">
          <p className="mb-2 text-sm font-medium">Adjust stock</p>
          <AdjustForm
            variantId={editingRow}
            locations={active}
            pending={adjust.isPending}
            error={adjust.isError ? adjust.error.message : null}
            onSubmit={(input) => { adjust.mutate(input); }}
          />
        </div>
      )}
      <DataTable<StockRow>
        testId="inventory-table"
        queryKey={["inventory", params.toString()]}
        url="/api/inventory"
        params={params}
        columns={columns}
        getRowId={(r) => r.variant_id}
        emptyText="No stock matches."
      />
    </div>
  );
}
