"use server";

import {
  accountDeliverySettings,
  accountDeliveryTarget,
  customerGroupUpdate,
  customerInternal,
  customerStatusUpdate,
  parseCustomerCsv,
  type AccountDeliveryTarget,
} from "@ecom/validation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/lib/admin-errors";
import { guardAction, rpcFailure } from "@/lib/rpc";
import { createClient } from "@/lib/supabase";

export async function setCustomerStatus(input: unknown): Promise<ActionResult<{ sessionsRevoked: number }>> {
  const g = await guardAction("customers.block", customerStatusUpdate, input, { fresh: true });
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_set_customer_status", {
    p_profile_id: g.data.profileId,
    p_status: g.data.status,
    ...(g.data.reason ? { p_reason: g.data.reason } : {}),
  });
  if (error) return rpcFailure(error);
  const r = data as unknown as { sessions_revoked?: number };
  revalidatePath(`/customers/${g.data.profileId}`);
  return {
    ok: true,
    data: { sessionsRevoked: r.sessions_revoked ?? 0 },
    message: g.data.status === "blocked" ? "Customer blocked: signed out everywhere, and login and checkout are refused." : "Customer unblocked.",
  };
}

export async function forceLogout(input: unknown): Promise<ActionResult<{ sessionsRevoked: number }>> {
  const g = await guardAction("customers.block", z.object({ profileId: z.uuid() }), input, { fresh: true });
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_force_logout", { p_profile_id: g.data.profileId });
  if (error) return rpcFailure(error);
  const n = (data as unknown as { sessions_revoked: number }).sessions_revoked;
  revalidatePath(`/customers/${g.data.profileId}`);
  return { ok: true, data: { sessionsRevoked: n }, message: `Signed out of ${n} session${n === 1 ? "" : "s"}.` };
}

/** Tags and internal notes (RLS: customers.edit; the audit trigger records the change). */
export async function saveCustomerInternal(input: unknown): Promise<ActionResult> {
  const g = await guardAction("customers.edit", customerInternal, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { error } = await supabase
    .from("customer_internal")
    .upsert({ profile_id: g.data.profileId, tags: g.data.tags, notes: g.data.notes, updated_by: g.staff.userId }, { onConflict: "profile_id" });
  if (error) return rpcFailure(error);
  revalidatePath(`/customers/${g.data.profileId}`);
  return { ok: true, data: undefined, message: "Saved." };
}

export async function setCustomerGroup(input: unknown): Promise<ActionResult> {
  const g = await guardAction("customers.edit", customerGroupUpdate, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { error } = await supabase.from("profiles").update({ customer_group_id: g.data.groupId ?? null }).eq("id", g.data.profileId);
  if (error) return rpcFailure(error);
  revalidatePath(`/customers/${g.data.profileId}`);
  return { ok: true, data: undefined, message: "Group updated." };
}

/** One customer's account delivery settings (spec section 6). `settings: null` removes them. */
export async function saveAccountDelivery(input: unknown): Promise<ActionResult> {
  const schema = z.object({ profileId: z.uuid(), settings: accountDeliverySettings.nullable() });
  const g = await guardAction("customers.edit_delivery", schema, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_apply_account_delivery", {
    p_target: { profile_ids: [g.data.profileId] },
    p_settings: g.data.settings,
  });
  if (error) return rpcFailure(error);
  revalidatePath(`/customers/${g.data.profileId}`);
  return { ok: true, data: undefined, message: g.data.settings ? "Delivery settings saved. They apply from the customer's next quote." : "Delivery settings removed." };
}

/**
 * Bulk-apply account delivery settings to customers by tag, group or CSV of
 * emails/ids. Synchronous up to 5000 customers (one set-based statement);
 * larger batches belong to the background job queue (Phase 6).
 */
export async function bulkApplyAccountDelivery(input: unknown): Promise<ActionResult<{ count: number; unmatched: number; invalid: string[] }>> {
  const schema = z.object({
    by: z.enum(["tag", "group", "csv"]),
    tag: z.string().optional(),
    groupId: z.string().optional(),
    csv: z.string().max(500_000).optional(),
    clear: z.boolean().default(false),
    settings: accountDeliverySettings,
  });
  const g = await guardAction("customers.edit_delivery", schema, input, { fresh: true });
  if (!g.ok) return g;
  const supabase = await createClient();

  let target: AccountDeliveryTarget;
  let unmatched = 0;
  let invalid: string[] = [];
  if (g.data.by === "csv") {
    const parsed = parseCustomerCsv(g.data.csv ?? "");
    invalid = parsed.invalid;
    const ids = new Set(parsed.ids);
    for (let i = 0; i < parsed.emails.length; i += 500) {
      const chunk = parsed.emails.slice(i, i + 500);
      const { data, error } = await supabase.from("profiles").select("id, email").in("email", chunk);
      if (error) return rpcFailure(error);
      for (const row of data) ids.add(row.id);
      unmatched += chunk.length - data.length;
    }
    if (ids.size === 0) return { ok: false, error: "No customers in the file matched.", code: "invalid_request" };
    target = { profile_ids: [...ids] };
  } else if (g.data.by === "tag") {
    target = { tag: g.data.tag ?? "" };
  } else {
    target = { group_id: g.data.groupId ?? "" };
  }
  const t = accountDeliveryTarget.safeParse(target);
  if (!t.success) return { ok: false, error: t.error.issues[0]?.message ?? "Pick who to apply the settings to.", code: "invalid_request" };

  const { data, error } = await supabase.rpc("admin_apply_account_delivery", { p_target: t.data, p_settings: g.data.clear ? null : g.data.settings });
  if (error) return rpcFailure(error);
  const count = (data as unknown as { count: number }).count;
  revalidatePath("/customers");
  return {
    ok: true,
    data: { count, unmatched, invalid },
    message: `${g.data.clear ? "Removed settings for" : "Applied to"} ${count} customer${count === 1 ? "" : "s"}.${unmatched ? ` ${unmatched} emails didn't match a customer.` : ""}`,
  };
}
