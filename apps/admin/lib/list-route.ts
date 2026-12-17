import "server-only";
import type { Permission } from "@ecom/core";
import { encodeListCursor, parseListParams, toRpcFilters } from "@ecom/validation";
import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import { ForbiddenError, requirePermission } from "./staff";
import { createClient } from "./supabase";

type ListRpc = "admin_orders_list" | "admin_customers_list" | "admin_inventory_list" | "admin_products_list" | "admin_audit_list";

export interface ListPage<Row> {
  rows: Row[];
  nextCursor: string | null;
  [extra: string]: unknown;
}

/**
 * GET handler for a keyset-paginated admin list: permission check, filter
 * validation, one database call. Responses are private and never cached.
 */
export function listRoute(permission: Permission, schema: z.ZodObject, rpc: ListRpc) {
  return async function GET(req: NextRequest) {
    try {
      await requirePermission(permission);
    } catch (err) {
      if (err instanceof ForbiddenError) return NextResponse.json({ error: "forbidden" }, { status: 403 });
      throw err;
    }
    const { filters, error, cursor, limit } = parseListParams(schema, req.nextUrl.searchParams);
    if (!filters) return NextResponse.json({ error: error ?? "invalid_filters" }, { status: 400 });

    const supabase = await createClient();
    const { data, error: dbError } = await supabase.rpc(rpc, { p_filters: toRpcFilters(filters), p_cursor: cursor, p_limit: limit });
    if (dbError) {
      const status = dbError.code === "42501" ? 403 : dbError.code === "22P02" ? 400 : 500;
      if (status === 500) console.error(`${rpc} failed`, dbError);
      return NextResponse.json({ error: status === 403 ? "forbidden" : "list_failed" }, { status });
    }
    const page = data as { rows: unknown[]; next_cursor: Record<string, string> | null } & Record<string, unknown>;
    const { rows, next_cursor, has_more: _hasMore, ...extra } = page;
    return NextResponse.json(
      { rows, nextCursor: encodeListCursor(next_cursor), ...extra },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  };
}
