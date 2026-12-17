"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { DataTable, type Column } from "@/components/data-table";
import { ListFilters } from "@/components/list-filters";
import { badgeClass, formatDate, formatMoney, humanize } from "@/lib/format";

interface CustomerRow {
  id: string;
  full_name: string | null;
  email: string | null;
  email_verified: boolean;
  phone: string | null;
  phone_verified: boolean;
  status: string;
  created_at: string;
  group_name: string | null;
  tags: string[];
  orders_count: number;
  lifetime_value_cents: number;
  last_order_at: string | null;
}

export function CustomersList({ groups, currency, timezone, canBulkDelivery }: { groups: { id: string; name: string }[]; currency: string; timezone: string; canBulkDelivery: boolean }) {
  const sp = useSearchParams();
  const params = useMemo(() => new URLSearchParams(sp), [sp]);
  const columns = useMemo<Column<CustomerRow>[]>(
    () => [
      {
        id: "name",
        header: "Customer",
        cell: (c) => (
          <Link href={`/customers/${c.id}`} className="font-medium hover:underline">
            {c.full_name || c.email || c.phone || "—"}
          </Link>
        ),
      },
      {
        id: "contact",
        header: "Email / phone",
        cell: (c) => (
          <span className="block max-w-64 truncate text-muted-foreground">
            {c.email}{c.email && !c.email_verified ? " (unverified)" : ""}{c.phone ? ` · ${c.phone}` : ""}
          </span>
        ),
      },
      { id: "status", header: "Status", cell: (c) => <span className={badgeClass(c.status)}>{humanize(c.status)}</span> },
      { id: "group", header: "Group", cell: (c) => c.group_name ?? "—" },
      { id: "tags", header: "Tags", cell: (c) => <span className="text-xs">{c.tags.join(", ")}</span> },
      { id: "orders", header: "Orders", className: "text-right", cell: (c) => <span className="tabular-nums">{c.orders_count}</span> },
      { id: "ltv", header: "Lifetime value", className: "text-right", cell: (c) => <span className="tabular-nums">{formatMoney(c.lifetime_value_cents, currency)}</span> },
      { id: "last", header: "Last order", cell: (c) => formatDate(c.last_order_at, timezone) },
    ],
    [currency, timezone],
  );
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Customers</h1>
        {canBulkDelivery && (
          <Link href="/customers/bulk-delivery" className="rounded-md border border-border px-3 py-2 text-sm hover:bg-muted">
            Bulk delivery settings
          </Link>
        )}
      </div>
      <ListFilters
        fields={[
          { name: "q", label: "Search", placeholder: "Name, email or phone" },
          { name: "status", label: "Status", type: "select", options: [{ value: "active", label: "Active" }, { value: "blocked", label: "Blocked" }] },
          { name: "group_id", label: "Group", type: "select", options: groups.map((g) => ({ value: g.id, label: g.name })) },
          { name: "tag", label: "Tag" },
        ]}
      />
      <DataTable<CustomerRow>
        testId="customers-table"
        queryKey={["customers", params.toString()]}
        url="/api/customers"
        params={params}
        columns={columns}
        getRowId={(c) => c.id}
        rowHref={(c) => `/customers/${c.id}`}
        emptyText="No customers match."
      />
    </div>
  );
}
