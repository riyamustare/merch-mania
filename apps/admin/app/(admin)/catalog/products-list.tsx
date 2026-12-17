"use client";

import { buttonVariants } from "@ecom/ui";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { DataTable, type Column } from "@/components/data-table";
import { ListFilters } from "@/components/list-filters";
import { badgeClass, formatDate, formatDateTime, formatMoney, humanize, productImageUrl } from "@/lib/format";

interface ProductRow {
  id: string;
  title: string;
  slug: string;
  brand: string | null;
  status: string;
  publish_at: string | null;
  price_min_cents: number | null;
  price_max_cents: number | null;
  created_at: string;
  variants: number;
  available: number;
  image: string | null;
}

export function ProductsList({ categories, currency, timezone, canWrite }: { categories: { id: string; name: string }[]; currency: string; timezone: string; canWrite: boolean }) {
  const sp = useSearchParams();
  const params = useMemo(() => new URLSearchParams(sp), [sp]);
  const columns = useMemo<Column<ProductRow>[]>(
    () => [
      {
        id: "image",
        header: "",
        cell: (p) => {
          const src = productImageUrl(p.image);
          // eslint-disable-next-line @next/next/no-img-element -- tiny admin thumbnail; no optimisation needed
          return src ? <img src={src} alt="" width={32} height={32} loading="lazy" className="size-8 rounded object-cover" /> : <span className="block size-8 rounded bg-muted" />;
        },
      },
      {
        id: "title",
        header: "Product",
        cell: (p) => (
          <Link href={`/catalog/${p.id}`} className="block max-w-80 truncate font-medium hover:underline">
            {p.title}
          </Link>
        ),
      },
      {
        id: "status",
        header: "Status",
        cell: (p) => (
          <span className="flex flex-col">
            <span className={badgeClass(p.status)}>{humanize(p.status)}</span>
            {p.status === "draft" && p.publish_at && <span className="text-xs text-muted-foreground">Publishes {formatDateTime(p.publish_at, timezone)}</span>}
          </span>
        ),
      },
      {
        id: "price",
        header: "Price",
        className: "text-right",
        cell: (p) =>
          p.price_min_cents === null ? "—" : (
            <span className="tabular-nums">
              {formatMoney(p.price_min_cents, currency)}
              {p.price_max_cents !== null && p.price_max_cents !== p.price_min_cents ? `–${formatMoney(p.price_max_cents, currency)}` : ""}
            </span>
          ),
      },
      { id: "variants", header: "Variants", className: "text-right", cell: (p) => <span className="tabular-nums">{p.variants}</span> },
      { id: "available", header: "Available", className: "text-right", cell: (p) => <span className={`tabular-nums ${p.available <= 0 ? "text-destructive" : ""}`}>{p.available}</span> },
      { id: "created", header: "Created", cell: (p) => formatDate(p.created_at, timezone) },
    ],
    [currency, timezone],
  );
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Products</h1>
        {canWrite && <Link href="/catalog/new" className={buttonVariants({ size: "sm" })}>New product</Link>}
      </div>
      <ListFilters
        fields={[
          { name: "q", label: "Search", placeholder: "Title or exact SKU" },
          { name: "status", label: "Status", type: "select", options: ["draft", "active", "archived"].map((s) => ({ value: s, label: humanize(s) })) },
          { name: "category_id", label: "Category", type: "select", options: categories.map((c) => ({ value: c.id, label: c.name })) },
        ]}
      />
      <DataTable<ProductRow>
        testId="products-table"
        queryKey={["products", params.toString()]}
        url="/api/products"
        params={params}
        columns={columns}
        getRowId={(r) => r.id}
        rowHref={(r) => `/catalog/${r.id}`}
        emptyText="No products match."
      />
    </div>
  );
}
