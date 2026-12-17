"use client";

import Link from "next/link";
import { useMemo } from "react";
import { DataTable, type Column } from "@/components/data-table";
import { badgeClass, formatDateTime, formatMoney, humanize } from "@/lib/format";
import type { OrderRow } from "../../orders/orders-list";

/** The customer's order history: the orders list filtered by profile (same keyset route and index). */
export function CustomerOrders({ profileId, currency, timezone }: { profileId: string; currency: string; timezone: string }) {
  const params = useMemo(() => new URLSearchParams({ profile_id: profileId }), [profileId]);
  const columns = useMemo<Column<OrderRow>[]>(
    () => [
      { id: "n", header: "Order", cell: (o) => <Link href={`/orders/${o.id}`} className="font-medium hover:underline">{o.display_number}</Link> },
      { id: "d", header: "Placed", cell: (o) => formatDateTime(o.placed_at, timezone) },
      { id: "s", header: "Status", cell: (o) => <span className={badgeClass(o.status)}>{humanize(o.status)}</span> },
      { id: "p", header: "Payment", cell: (o) => <span className={badgeClass(o.payment_status)}>{humanize(o.payment_status)}</span> },
      { id: "t", header: "Total", className: "text-right", cell: (o) => <span className="tabular-nums">{formatMoney(o.total_cents, o.currency || currency)}</span> },
    ],
    [currency, timezone],
  );
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium">Order history</h2>
      <DataTable<OrderRow>
        queryKey={["orders", params.toString()]}
        url="/api/orders"
        params={params}
        columns={columns}
        getRowId={(o) => o.id}
        rowHref={(o) => `/orders/${o.id}`}
        emptyText="No orders yet."
      />
    </section>
  );
}
