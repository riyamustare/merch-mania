import "server-only";
import { uuid } from "@ecom/validation";
import type { OrderLookup } from "./checkout-types";
import { createClient } from "./supabase";

/** Order by id + access token (the capability link from checkout and emails). */
export async function lookupOrder(id: string, token: string | undefined): Promise<OrderLookup | null> {
  if (!uuid.safeParse(id).success || !token || !uuid.safeParse(token).success) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("order_lookup", { p_order_id: id, p_access_token: token });
  if (error) {
    console.error(JSON.stringify({ level: "error", msg: "order_lookup failed", error: error.message }));
    throw new Error("order lookup failed");
  }
  return (data as unknown as OrderLookup | null) ?? null;
}

export const STATUS_TEXT: Record<string, string> = {
  pending: "Awaiting payment",
  confirmed: "Confirmed",
  processing: "Being prepared",
  shipped: "Shipped",
  delivered: "Delivered",
  completed: "Completed",
  cancelled: "Cancelled",
  refunded: "Refunded",
};

export const PAYMENT_TEXT: Record<string, string> = {
  pending: "Not paid yet",
  requires_action: "Needs your action",
  authorized: "Authorised",
  paid: "Paid",
  failed: "Payment failed",
  voided: "Voided",
  refunded: "Refunded",
  partially_refunded: "Partially refunded",
};
