"use client";

import { Alert, Button } from "@ecom/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { updateOrderStatus, type BulkStatusResult } from "@/app/actions/orders";
import { DataTable, type Column, type ListData } from "@/components/data-table";
import { ListFilters } from "@/components/list-filters";
import { LiveOrderFeed } from "@/components/live-order-feed";
import { badgeClass, formatDateTime, formatMoney, humanize, paymentMethodLabel } from "@/lib/format";

export interface OrderRow {
  id: string;
  order_number: number;
  display_number: string;
  placed_at: string;
  status: string;
  payment_status: string;
  fulfillment_status: string;
  payment_provider: string;
  total_cents: number;
  refunded_cents: number;
  currency: string;
  contact_email: string | null;
  customer_name: string | null;
  delivery_method: string | null;
}

const BULK_ACTIONS = [
  { key: "status:processing", label: "Mark processing", field: "status", to: "processing", needs: "edit" },
  { key: "status:completed", label: "Mark completed", field: "status", to: "completed", needs: "edit" },
  { key: "fulfillment_status:packed", label: "Mark packed", field: "fulfillment_status", to: "packed", needs: "fulfil" },
  { key: "fulfillment_status:shipped", label: "Mark shipped", field: "fulfillment_status", to: "shipped", needs: "fulfil" },
  { key: "fulfillment_status:delivered", label: "Mark delivered", field: "fulfillment_status", to: "delivered", needs: "fulfil" },
  { key: "fulfillment_status:ready_for_pickup", label: "Ready for pickup", field: "fulfillment_status", to: "ready_for_pickup", needs: "fulfil" },
  { key: "fulfillment_status:picked_up", label: "Picked up", field: "fulfillment_status", to: "picked_up", needs: "fulfil" },
] as const;

const opts = (values: string[]) => values.map((v) => ({ value: v, label: humanize(v) }));

export function OrdersList({
  methods,
  currency,
  timezone,
  canEdit,
  canFulfil,
  canCreate,
}: {
  methods: { id: string; name: string }[];
  currency: string;
  timezone: string;
  canEdit: boolean;
  canFulfil: boolean;
  canCreate: boolean;
}) {
  const searchParams = useSearchParams();
  const params = useMemo(() => new URLSearchParams(searchParams), [searchParams]);
  const queryKey = useMemo(() => ["orders", params.toString()], [params]);
  const qc = useQueryClient();
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [action, setAction] = useState("");
  const [notice, setNotice] = useState<{ tone: "success" | "warning" | "error"; text: string } | null>(null);
  const actions = BULK_ACTIONS.filter((a) => (a.needs === "edit" ? canEdit : canFulfil));

  // Bulk status change with an optimistic update: selected rows show the new
  // status at once; rows the server skipped (invalid transition) roll back
  // when the list is refetched.
  const bulk = useMutation({
    mutationFn: async (vars: { ids: string[]; field: "status" | "fulfillment_status"; to: string }) => {
      const res = await updateOrderStatus(vars);
      if (!res.ok) throw new Error(res.error);
      return res.data;
    },
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["orders"] });
      const snapshot = qc.getQueriesData<ListData<OrderRow>>({ queryKey: ["orders"] });
      const ids = new Set(vars.ids);
      qc.setQueriesData<ListData<OrderRow>>({ queryKey: ["orders"] }, (old) =>
        old && {
          ...old,
          pages: old.pages.map((p) => ({ ...p, rows: p.rows.map((r) => (ids.has(r.id) ? { ...r, [vars.field]: vars.to } : r)) })),
        },
      );
      return { snapshot };
    },
    onError: (err, _vars, ctx) => {
      for (const [key, data] of ctx?.snapshot ?? []) qc.setQueryData(key, data);
      setNotice({ tone: "error", text: err.message });
    },
    onSuccess: (r: BulkStatusResult) => {
      setSelection(new Set());
      setNotice(
        r.skipped.length
          ? {
              tone: "warning",
              text: `${r.updated.length} updated, ${r.skipped.length} skipped (${[...new Set(r.skipped.map((s) => humanize(s.reason)))].join(", ")}).`,
            }
          : { tone: "success", text: `${r.updated.length} order${r.updated.length === 1 ? "" : "s"} updated.` },
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["orders"] }),
  });

  const columns = useMemo<Column<OrderRow>[]>(
    () => [
      {
        id: "number",
        header: "Order",
        cell: (o) => (
          <Link href={`/orders/${o.id}`} className="font-medium hover:underline">
            {o.display_number}
          </Link>
        ),
      },
      { id: "placed", header: "Placed", cell: (o) => <span className="whitespace-nowrap">{formatDateTime(o.placed_at, timezone)}</span> },
      {
        id: "customer",
        header: "Customer",
        cell: (o) => (
          <span className="block max-w-56 truncate" title={o.contact_email ?? ""}>
            {o.customer_name ?? o.contact_email ?? "Guest"}
          </span>
        ),
      },
      { id: "status", header: "Status", cell: (o) => <span className={badgeClass(o.status)}>{humanize(o.status)}</span> },
      {
        id: "payment",
        header: "Payment",
        cell: (o) => (
          <span className="whitespace-nowrap">
            <span className={badgeClass(o.payment_status)}>{humanize(o.payment_status)}</span>{" "}
            <span className="text-xs text-muted-foreground">{paymentMethodLabel(o.payment_provider, true)}</span>
          </span>
        ),
      },
      { id: "fulfilment", header: "Fulfilment", cell: (o) => <span className={badgeClass(o.fulfillment_status)}>{humanize(o.fulfillment_status)}</span> },
      { id: "delivery", header: "Delivery", cell: (o) => <span className="whitespace-nowrap text-muted-foreground">{o.delivery_method ?? "—"}</span> },
      { id: "total", header: "Total", className: "text-right", cell: (o) => <span className="tabular-nums">{formatMoney(o.total_cents, o.currency || currency)}</span> },
    ],
    [currency, timezone],
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Orders</h1>
        <div className="flex items-center gap-3">
          <LiveOrderFeed onShow={() => void qc.invalidateQueries({ queryKey: ["orders"] })} />
          {canCreate && (
            <Link href="/orders/new" className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">
              New phone order
            </Link>
          )}
        </div>
      </div>

      <ListFilters
        fields={[
          { name: "q", label: "Search", placeholder: "Order #, email, phone, name" },
          { name: "status", label: "Status", type: "select", options: opts(["pending", "confirmed", "processing", "completed", "cancelled"]) },
          { name: "payment_status", label: "Payment", type: "select", options: opts(["pending", "authorized", "paid", "partially_refunded", "refunded", "failed", "voided"]) },
          { name: "fulfillment_status", label: "Fulfilment", type: "select", options: opts(["unfulfilled", "packed", "shipped", "delivered", "ready_for_pickup", "picked_up", "returned", "cancelled"]) },
          { name: "payment_provider", label: "Method", type: "select", options: [{ value: "stripe", label: "Card (Stripe)" }, { value: "razorpay", label: "Razorpay" }, { value: "cod", label: "Cash on delivery" }] },
          { name: "delivery_method_id", label: "Delivery", type: "select", options: methods.map((m) => ({ value: m.id, label: m.name })) },
          { name: "from", label: "From", type: "date" },
          { name: "to", label: "To", type: "date" },
        ]}
      />

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {actions.length > 0 && selection.size > 0 && (
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/50 p-2 text-sm" role="region" aria-label="Bulk actions">
          <span>{selection.size} selected</span>
          <select
            aria-label="Bulk action"
            value={action}
            onChange={(e) => { setAction(e.target.value); }}
            className="h-9 rounded-md border border-border bg-background px-2"
          >
            <option value="">Choose an action…</option>
            {actions.map((a) => (
              <option key={a.key} value={a.key}>{a.label}</option>
            ))}
          </select>
          <Button
            size="sm"
            disabled={!action || bulk.isPending}
            onClick={() => {
              const a = actions.find((x) => x.key === action);
              if (a) bulk.mutate({ ids: [...selection], field: a.field, to: a.to });
            }}
          >
            {bulk.isPending ? "Applying…" : "Apply"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { setSelection(new Set()); }}>Clear selection</Button>
        </div>
      )}

      <DataTable<OrderRow>
        testId="orders-table"
        queryKey={queryKey}
        url="/api/orders"
        params={params}
        columns={columns}
        getRowId={(o) => o.id}
        rowHref={(o) => `/orders/${o.id}`}
        {...(actions.length ? { selection, onSelectionChange: setSelection } : {})}
        emptyText="No orders match these filters."
      />
    </div>
  );
}
