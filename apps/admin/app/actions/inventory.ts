"use server";

import { stockAdjust } from "@ecom/validation";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/admin-errors";
import { guardAction, rpcFailure } from "@/lib/rpc";
import { createClient } from "@/lib/supabase";

/**
 * Stock adjustment with a reason: one database call that locks the level row,
 * refuses to go below what's reserved for orders, records the adjustment with
 * its author and writes the audit log. Storefront availability follows via
 * the existing stock trigger (revalidation queue).
 */
export async function adjustStock(input: unknown): Promise<ActionResult<{ on_hand: number; reserved: number; delta: number }>> {
  const g = await guardAction("inventory.adjust", stockAdjust, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_adjust_stock", {
    p_variant_id: g.data.variantId,
    p_location_id: g.data.locationId,
    p_mode: g.data.mode,
    p_qty: g.data.qty,
    p_reason_code: g.data.reasonCode,
    p_reason: g.data.reason,
  });
  if (error) return rpcFailure(error);
  revalidatePath(`/inventory/${g.data.variantId}`);
  const r = data as unknown as { on_hand: number; reserved: number; delta: number };
  return { ok: true, data: r, message: r.delta === 0 ? "No change." : `Stock ${r.delta > 0 ? "+" : ""}${r.delta}. On hand now ${r.on_hand}.` };
}
