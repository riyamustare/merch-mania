"use server";

import { getPaymentProvider, isOnlineProvider } from "@ecom/server";
import {
  manualOrder,
  orderAddressUpdate,
  orderCancel,
  orderDeliveryUpdate,
  orderNote,
  orderStatusUpdate,
  refundCreate,
  toAddressJson,
} from "@ecom/validation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { adminErrorMessage, type ActionResult } from "@/lib/admin-errors";
import { guardAction, rpcFailure } from "@/lib/rpc";
import { createClient } from "@/lib/supabase";

/**
 * Order server actions. Pattern for each: requirePermission (+ fresh staff
 * check for money and destructive actions) → zod → one database function that
 * re-checks the permission claim, validates the state machine, writes the
 * order timeline and the audit log, all in one transaction.
 */

export interface BulkStatusResult {
  updated: string[];
  skipped: { id: string; order_number?: number; reason: string }[];
}

export async function updateOrderStatus(input: unknown): Promise<ActionResult<BulkStatusResult>> {
  const field = (input as { field?: string } | null)?.field;
  const g = await guardAction(field === "status" ? "orders.edit" : "orders.fulfil", orderStatusUpdate, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_update_order_status", { p_order_ids: g.data.ids, p_field: g.data.field, p_to: g.data.to });
  if (error) return rpcFailure(error);
  const result = data as unknown as BulkStatusResult;
  for (const id of result.updated) revalidatePath(`/orders/${id}`);
  return { ok: true, data: result };
}

export async function cancelOrder(input: unknown): Promise<ActionResult<{ refundableCents: number }>> {
  const g = await guardAction("orders.cancel", orderCancel, input, { fresh: true });
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_cancel_order", { p_order_id: g.data.orderId, ...(g.data.reason ? { p_reason: g.data.reason } : {}) });
  if (error) return rpcFailure(error);
  const r = data as unknown as { refundable_cents: number; payment_provider: string; previous_payment_status: string; provider_ref: string | null };

  // A card payment that was authorised but never captured is released at the
  // provider too (best effort: the authorisation would lapse on its own).
  if (isOnlineProvider(r.payment_provider) && r.provider_ref && ["pending", "authorized", "failed"].includes(r.previous_payment_status)) {
    await getPaymentProvider(r.payment_provider)?.cancelPayment(r.provider_ref).catch((err: unknown) => {
      console.error(`${r.payment_provider} cancel failed (authorisation will expire)`, err);
    });
  }
  revalidatePath(`/orders/${g.data.orderId}`);
  return {
    ok: true,
    data: { refundableCents: r.refundable_cents },
    message: r.refundable_cents > 0 ? "Order cancelled. The customer has paid: issue a refund below." : "Order cancelled and stock released.",
  };
}

interface RefundRow {
  id: string;
  status: "pending" | "succeeded" | "failed";
  amount_cents: number;
}

/**
 * Calls the gateway that took the payment (Stripe or Razorpay, from the order,
 * not the current store setting) for a pending refund and records the outcome.
 * Safe to repeat: both gateways are called idempotently per refund id, and the
 * refund is claimed in the database first so two calls never run at once
 * (Razorpay has no idempotency key; concurrent calls could both pay out).
 */
async function settleCardRefund(refund: RefundRow, provider: string, providerRef: string | null): Promise<ActionResult<RefundRow>> {
  const supabase = await createClient();
  const gateway = getPaymentProvider(provider);
  if (!gateway || !providerRef) return { ok: false, error: adminErrorMessage("gateway_not_configured"), code: "gateway_not_configured" };
  const claim = await supabase.rpc("admin_refund_claim", { p_refund_id: refund.id });
  if (claim.error) return rpcFailure(claim.error);
  if (!claim.data) return { ok: false, error: adminErrorMessage("refund_in_progress"), code: "refund_in_progress" };
  let outcome: { status: "succeeded" | "failed"; ref: string | null };
  try {
    const r = await gateway.refundPayment({ refundId: refund.id, providerRef, amountCents: refund.amount_cents });
    // "pending" means accepted and on its way (bank refunds settle later).
    outcome = { status: r.status === "failed" || r.status === "canceled" ? "failed" : "succeeded", ref: r.providerRef };
  } catch (err) {
    // Network/5xx: leave the refund pending so staff can retry (same idempotency key).
    console.error(`${provider} refund failed`, err);
    await supabase.rpc("admin_refund_claim", { p_refund_id: refund.id, p_release: true });
    return { ok: false, error: adminErrorMessage("provider_error"), code: "provider_error" };
  }
  const { data, error } = await supabase.rpc("admin_refund_finalize", { p_refund_id: refund.id, p_status: outcome.status, ...(outcome.ref ? { p_provider_ref: outcome.ref } : {}) });
  if (error) return rpcFailure(error);
  const row = data as unknown as RefundRow;
  return row.status === "succeeded"
    ? { ok: true, data: row, message: "Refund issued." }
    : { ok: false, error: "The payment provider declined the refund.", code: "provider_declined" };
}

export async function createRefund(input: unknown): Promise<ActionResult<RefundRow>> {
  const g = await guardAction("orders.refund", refundCreate, input, { fresh: true });
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_refund_create", {
    p_order_id: g.data.orderId,
    p_amount_cents: g.data.amountCents,
    p_reason: g.data.reason,
    p_idempotency_key: g.data.idempotencyKey,
    p_items: g.data.items,
    p_restock: g.data.restock,
  });
  if (error) return rpcFailure(error);
  const r = data as unknown as { refund: RefundRow; provider: string; provider_ref: string | null };
  let result: ActionResult<RefundRow> = { ok: true, data: r.refund, message: "Refund recorded." };
  if (r.refund.status === "pending" && isOnlineProvider(r.provider)) result = await settleCardRefund(r.refund, r.provider, r.provider_ref);
  revalidatePath(`/orders/${g.data.orderId}`);
  return result;
}

export async function retryRefund(input: unknown): Promise<ActionResult<RefundRow>> {
  const g = await guardAction("orders.refund", z.object({ orderId: z.uuid(), refundId: z.uuid() }), input, { fresh: true });
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data: refund, error } = await supabase
    .from("refunds")
    .select("id, status, amount_cents, order_id, payments(provider, provider_ref)")
    .eq("id", g.data.refundId)
    .eq("order_id", g.data.orderId)
    .maybeSingle();
  if (error || !refund) return { ok: false, error: adminErrorMessage("not_found"), code: "not_found" };
  if (refund.status !== "pending") return { ok: true, data: refund, message: "This refund is already settled." };
  const result = await settleCardRefund(refund, refund.payments?.provider ?? "", refund.payments?.provider_ref ?? null);
  revalidatePath(`/orders/${g.data.orderId}`);
  return result;
}

export async function addOrderNote(input: unknown): Promise<ActionResult<{ id: string }>> {
  const g = await guardAction("orders.edit", orderNote, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_add_order_note", { p_order_id: g.data.orderId, p_note: g.data.note });
  if (error) return rpcFailure(error);
  revalidatePath(`/orders/${g.data.orderId}`);
  return { ok: true, data: data as unknown as { id: string } };
}

export async function updateOrderAddress(input: unknown): Promise<ActionResult> {
  const g = await guardAction("orders.edit", orderAddressUpdate, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_update_order_address", {
    p_order_id: g.data.orderId,
    p_kind: g.data.kind,
    p_address: toAddressJson(g.data.address) ?? {},
  });
  if (error) return rpcFailure(error);
  revalidatePath(`/orders/${g.data.orderId}`);
  return { ok: true, data: undefined, message: "Address updated." };
}

export async function updateOrderDelivery(input: unknown): Promise<ActionResult> {
  const g = await guardAction("orders.edit", orderDeliveryUpdate, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_update_order_delivery", {
    p_order_id: g.data.orderId,
    p_delivery_method_id: g.data.methodId,
    ...(g.data.slotId ? { p_delivery_slot_id: g.data.slotId } : {}),
    ...(g.data.pickupLocationId ? { p_pickup_location_id: g.data.pickupLocationId } : {}),
  });
  if (error) return rpcFailure(error);
  revalidatePath(`/orders/${g.data.orderId}`);
  return { ok: true, data: undefined, message: "Delivery updated. The order total is unchanged." };
}

function manualOrderArgs(o: z.infer<typeof manualOrder>, quoteOnly: boolean) {
  return {
    p_items: o.items,
    p_payment_provider: o.provider,
    p_delivery_method_id: o.methodId,
    p_quote_only: quoteOnly,
    ...(quoteOnly ? {} : { p_idempotency_key: o.idempotencyKey }),
    ...(o.profileId ? { p_profile_id: o.profileId } : {}),
    p_contact: { ...(o.contactEmail ? { email: o.contactEmail } : {}), ...(o.contactPhone ? { phone: o.contactPhone } : {}) },
    p_address: toAddressJson(o.address) ?? {},
    ...(o.slotId ? { p_delivery_slot_id: o.slotId } : {}),
    ...(o.pickupLocationId ? { p_pickup_location_id: o.pickupLocationId } : {}),
    ...(o.discountCode ? { p_discount_code: o.discountCode } : {}),
    ...(o.note ? { p_customer_note: o.note } : {}),
    ...(o.expectedTotalCents !== undefined && !quoteOnly ? { p_expected_total_cents: o.expectedTotalCents } : {}),
  };
}

export interface ManualQuote {
  total_cents: number;
  subtotal_cents: number;
  shipping_fee_cents: number;
  discount_cents: number;
  tax_cents: number;
  currency: string;
  problems: { code: string; title?: string }[];
  delivery_methods: { id: string; code: string; name: string; type: string; fee_cents: number; slots?: { id: string; date: string; start_time: string; end_time: string; remaining: number }[]; pickup_locations?: { id: string; name: string }[] }[];
  payment_providers: string[];
}

/** Prices a phone order with the customer's delivery rules, without placing it. */
export async function quoteManualOrder(input: unknown): Promise<ActionResult<ManualQuote>> {
  const g = await guardAction("orders.create", manualOrder, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_create_order", manualOrderArgs(g.data, true));
  if (error) return rpcFailure(error);
  return { ok: true, data: data as unknown as ManualQuote };
}

export async function createManualOrder(input: unknown): Promise<ActionResult<{ orderId: string; payToken: string | null }>> {
  const g = await guardAction("orders.create", manualOrder, input, { fresh: true });
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_create_order", manualOrderArgs(g.data, false));
  if (error) return rpcFailure(error);
  const r = data as unknown as { order_id: string; access_token: string; payment_provider: string };
  revalidatePath("/orders");
  return { ok: true, data: { orderId: r.order_id, payToken: isOnlineProvider(r.payment_provider) ? r.access_token : null } };
}
