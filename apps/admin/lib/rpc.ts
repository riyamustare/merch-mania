import "server-only";
import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";
import { adminErrorMessage, type ActionResult } from "./admin-errors";
import { ForbiddenError, requirePermission, type StaffContext } from "./staff";
import type { Permission } from "@ecom/core";

/** Maps a database error to an action result (codes from private.checkout_error / require_permission). */
export function rpcFailure(error: PostgrestError): { ok: false; error: string; code: string } {
  // Constraint violations from direct (RLS-checked) table writes.
  if (error.code === "23505") {
    const code = /sku/.test(error.message) ? "sku_taken" : /slug/.test(error.message) ? "slug_taken" : "duplicate";
    return { ok: false, error: adminErrorMessage(code), code };
  }
  if (error.code === "23503") return { ok: false, error: adminErrorMessage("in_use"), code: "in_use" };
  if (error.code === "42501") return { ok: false, error: adminErrorMessage("forbidden"), code: "forbidden" };
  if (error.code === "P0001") {
    const code = error.message;
    let message = adminErrorMessage(code);
    try {
      const detail = JSON.parse(error.details || "{}") as { max_cents?: number; problems?: { code: string; title?: string }[] };
      if (code === "invalid_amount" && typeof detail.max_cents === "number") {
        message = `You can refund at most ${(detail.max_cents / 100).toFixed(2)}.`;
      }
      const title = detail.problems?.[0]?.title;
      if (code === "out_of_stock" && title) message = `Not enough stock for ${title}.`;
    } catch {
      // detail is optional
    }
    return { ok: false, error: message, code };
  }
  console.error("admin rpc failed", error);
  return { ok: false, error: adminErrorMessage(null), code: "unknown" };
}

/**
 * The start of every admin server action: permission (fresh check of the
 * staff row for sensitive ones), then input validation.
 */
export async function guardAction<S extends z.ZodType>(
  permission: Permission,
  schema: S,
  input: unknown,
  opts: { fresh?: boolean } = {},
): Promise<{ ok: true; staff: StaffContext; data: z.infer<S> } | { ok: false; error: string; code?: string; fieldErrors?: Record<string, string[] | undefined> }> {
  try {
    const staff = await requirePermission(permission, opts);
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Some of the details are invalid.",
        code: "invalid_request",
        fieldErrors: z.flattenError(parsed.error).fieldErrors,
      };
    }
    return { ok: true, staff, data: parsed.data };
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, error: adminErrorMessage("forbidden"), code: "forbidden" };
    throw err;
  }
}

export type { ActionResult };
