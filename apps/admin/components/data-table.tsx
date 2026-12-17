"use client";

import { cn } from "@ecom/ui";
import { useInfiniteQuery, type InfiniteData, type QueryKey } from "@tanstack/react-query";
import { createColumnHelper, tableFeatures, useTable, type RowData } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, type ReactNode } from "react";

export interface Column<Row> {
  id: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  className?: string;
}

export interface Page<Row> {
  rows: Row[];
  nextCursor: string | null;
}

const features = tableFeatures({});

/** Fetches one page of an admin list route (keyset cursor, never OFFSET). */
export async function fetchPage<Row>(url: string, params: URLSearchParams, cursor: string | null): Promise<Page<Row>> {
  const qs = new URLSearchParams(params);
  if (cursor) qs.set("cursor", cursor);
  const res = await fetch(`${url}?${qs.toString()}`, { headers: { accept: "application/json" }, cache: "no-store" });
  if (res.status === 401 || res.redirected) {
    // Full reload on purpose: the session is gone, drop all client state.
    window.location.assign(new URL("/login", window.location.href).toString());
    throw new Error("signed out");
  }
  if (!res.ok) throw new Error(res.status === 403 ? "You don't have permission to see this list." : "Couldn't load the list.");
  return (await res.json()) as Page<Row>;
}

export type ListData<Row> = InfiniteData<Page<Row>, string | null>;

/**
 * Infinite, virtualized admin list. Pages come from a keyset-paginated route
 * handler; only the rows in view are rendered (TanStack Virtual), so a list of
 * thousands of loaded orders stays smooth. The table body keeps real <tr>
 * elements (spacer rows above and below) for accessibility.
 */
export function DataTable<Row extends RowData>({
  queryKey,
  url,
  params,
  columns,
  getRowId,
  selection,
  onSelectionChange,
  rowHref,
  emptyText = "Nothing here yet.",
  rowHeight = 44,
  testId,
}: {
  queryKey: QueryKey;
  url: string;
  params: URLSearchParams;
  columns: Column<Row>[];
  getRowId: (row: Row) => string;
  selection?: Set<string>;
  onSelectionChange?: (next: Set<string>) => void;
  rowHref?: (row: Row) => string;
  emptyText?: string;
  rowHeight?: number;
  testId?: string;
}) {
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => fetchPage<Row>(url, params, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.rows) ?? [], [query.data]);

  const tableColumns = useMemo(() => {
    const helper = createColumnHelper<typeof features, Row>();
    return helper.columns(columns.map((c) => helper.display({ id: c.id, header: () => c.header, cell: (info) => c.cell(info.row.original) })));
  }, [columns]);
  const table = useTable({ features, columns: tableColumns, data: rows, getRowId: (r: Row) => getRowId(r) });
  const modelRows = table.getRowModel().rows;

  const scrollRef = useRef<HTMLDivElement>(null);
  // TanStack Virtual returns non-memoizable functions; the React Compiler skips this component (expected).
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: modelRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 10,
  });
  const items = virtualizer.getVirtualItems();
  const lastIndex = items.at(-1)?.index ?? -1;

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  useEffect(() => {
    if (lastIndex >= modelRows.length - 15 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [lastIndex, modelRows.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const paddingTop = items[0]?.start ?? 0;
  const paddingBottom = items.length ? virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0) : 0;
  const colSpan = columns.length + (selection ? 1 : 0);
  const allSelected = selection !== undefined && rows.length > 0 && rows.every((r) => selection.has(getRowId(r)));

  const toggle = (id: string) => {
    if (!selection || !onSelectionChange) return;
    const next = new Set(selection);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectionChange(next);
  };

  return (
    <div className="rounded-md border border-border" data-testid={testId}>
      <div ref={scrollRef} className="max-h-[70vh] overflow-auto">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 z-10 bg-background shadow-[0_1px_0_var(--color-border)]">
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {selection && (
                  <th className="w-8 px-2 py-2 text-left">
                    <input
                      type="checkbox"
                      aria-label="Select all loaded rows"
                      checked={allSelected}
                      onChange={() => onSelectionChange?.(allSelected ? new Set() : new Set(rows.map(getRowId)))}
                    />
                  </th>
                )}
                {group.headers.map((header, i) => (
                  <th key={header.id} className={cn("px-3 py-2 text-left font-medium text-muted-foreground", columns[i]?.className)}>
                    <table.FlexRender header={header} />
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {paddingTop > 0 && (
              <tr aria-hidden style={{ height: paddingTop }}>
                <td colSpan={colSpan} />
              </tr>
            )}
            {items.map((item) => {
              const row = modelRows[item.index];
              if (!row) return null;
              const id = getRowId(row.original);
              const href = rowHref?.(row.original);
              return (
                <tr
                  key={row.id}
                  style={{ height: rowHeight }}
                  className={cn("border-t border-border hover:bg-muted/60", href && "cursor-pointer")}
                  onClick={(e) => {
                    if (!href || (e.target as HTMLElement).closest("a,button,input,label,select")) return;
                    window.location.assign(href);
                  }}
                  data-row-id={id}
                >
                  {selection && (
                    <td className="px-2">
                      <input type="checkbox" aria-label="Select row" checked={selection.has(id)} onChange={() => { toggle(id); }} />
                    </td>
                  )}
                  {row.getAllCells().map((cell, i) => (
                    <td key={cell.id} className={cn("px-3 py-1.5 align-middle", columns[i]?.className)}>
                      <table.FlexRender cell={cell} />
                    </td>
                  ))}
                </tr>
              );
            })}
            {paddingBottom > 0 && (
              <tr aria-hidden style={{ height: paddingBottom }}>
                <td colSpan={colSpan} />
              </tr>
            )}
          </tbody>
        </table>
        {query.isPending && <p className="p-4 text-sm text-muted-foreground">Loading…</p>}
        {query.isError && <p role="alert" className="p-4 text-sm text-destructive">{query.error.message}</p>}
        {query.isSuccess && rows.length === 0 && <p className="p-4 text-sm text-muted-foreground">{emptyText}</p>}
      </div>
      <div className="flex items-center justify-between border-t border-border px-3 py-2 text-xs text-muted-foreground">
        <span aria-live="polite">
          {rows.length} loaded{hasNextPage ? " · scroll for more" : ""}
          {selection && selection.size > 0 ? ` · ${selection.size} selected` : ""}
        </span>
        {hasNextPage && (
          <button type="button" className="underline" onClick={() => void fetchNextPage()} disabled={isFetchingNextPage}>
            {isFetchingNextPage ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
    </div>
  );
}
