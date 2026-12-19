import { createHmac, randomUUID } from "node:crypto";
import { service } from "./admin";
import { SUPABASE_URL } from "./env";

/** Matches supabase/functions/.env(.example) and the CI functions env. */
export const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? "whsec_local_test_secret";
export const RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET ?? "local_razorpay_webhook_secret";
/** The local Razorpay API mock (infra/docker-compose.dev.yml). */
export const RAZORPAY_MOCK_URL = process.env.RAZORPAY_API_BASE ?? "http://127.0.0.1:12112";

/**
 * An active product whose every variant is active, light enough for standard
 * delivery, and has plenty of stock, so the product page's default variant
 * can be bought.
 */
export async function buyableProduct(minStock = 20) {
  const { data, error } = await service
    .from("products")
    .select("id, slug, title, product_variants(id, is_active, weight_g, inventory_levels(on_hand, reserved))")
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .limit(200);
  if (error) throw error;
  const hit = data.find((p) =>
    p.product_variants.length > 0 &&
    p.product_variants.every((v) =>
      v.is_active && v.weight_g < 5000 &&
      v.inventory_levels.reduce((s, l) => s + l.on_hand - l.reserved, 0) >= minStock));
  if (!hit) throw new Error("no buyable product in seed data");
  return hit;
}

export async function availableStock(variantId: string): Promise<number> {
  const { data, error } = await service.from("inventory_levels").select("on_hand, reserved").eq("variant_id", variantId);
  if (error) throw error;
  return data.reduce((s, l) => s + l.on_hand - l.reserved, 0);
}

export async function profileIdByEmail(email: string): Promise<string> {
  const { data, error } = await service.from("profiles").select("id").eq("email", email).single();
  if (error) throw error;
  return data.id;
}

export async function methodId(code: string): Promise<string> {
  const { data, error } = await service.from("delivery_methods").select("id").eq("code", code).single();
  if (error) throw error;
  return data.id;
}

/** What an admin does on the customer's delivery tab (Phase 5 UI): restrict methods. */
export async function setAccountDelivery(profileId: string, allowedCodes: string[] | null) {
  if (allowedCodes === null) {
    const { error } = await service.from("account_delivery_settings").delete().eq("profile_id", profileId);
    if (error) throw error;
    return;
  }
  const ids = await Promise.all(allowedCodes.map(methodId));
  const { error } = await service.from("account_delivery_settings").upsert(
    { profile_id: profileId, allowed_method_ids: ids, default_method_id: ids[0] ?? null },
    { onConflict: "profile_id" },
  );
  if (error) throw error;
}

export async function clearAccountCart(profileId: string) {
  const { error } = await service.from("carts").delete().eq("profile_id", profileId);
  if (error) throw error;
}

/** Posts a Stripe-signed event to the webhook edge function, as Stripe would. */
export async function sendStripeEvent(type: string, object: Record<string, unknown>, secret = STRIPE_WEBHOOK_SECRET) {
  const event = { id: `evt_${randomUUID().replace(/-/g, "")}`, object: "event", type, created: Math.floor(Date.now() / 1000), data: { object } };
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", secret).update(`${String(t)}.${body}`).digest("hex");
  const res = await fetch(`${SUPABASE_URL}/functions/v1/stripe-webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": `t=${String(t)},v1=${sig}` },
    body,
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Posts a Razorpay-signed event to the webhook edge function, as Razorpay would. */
export async function sendRazorpayEvent(event: string, payload: Record<string, unknown>, secret = RAZORPAY_WEBHOOK_SECRET, eventId: string = randomUUID()) {
  const body = JSON.stringify({ entity: "event", account_id: "acc_test", event, contains: Object.keys(payload), payload, created_at: Math.floor(Date.now() / 1000) });
  const sig = createHmac("sha256", secret).update(body).digest("hex");
  const res = await fetch(`${SUPABASE_URL}/functions/v1/razorpay-webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-razorpay-signature": sig, "x-razorpay-event-id": eventId },
    body,
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** The shopper pays (or fails) in Razorpay's window: the mock records a payment for the order. */
export async function payRazorpayOrder(razorpayOrderId: string, status: "captured" | "failed" = "captured") {
  const res = await fetch(`${RAZORPAY_MOCK_URL}/_mock/orders/${razorpayOrderId}/pay`, { method: "POST", body: JSON.stringify({ status }) });
  if (!res.ok) throw new Error(`razorpay mock: HTTP ${String(res.status)}`);
  return ((await res.json()) as { payment: Record<string, unknown> }).payment;
}

/** Sets the gateway new checkouts use, bypassing the admin UI (for cleanup). */
export async function setCardProvider(provider: "stripe" | "razorpay") {
  const { error } = await service.from("store_settings").update({ card_provider: provider, card_enabled: true }).eq("id", true);
  if (error) throw error;
}

/** The store currency (seed: USD). Razorpay stores normally use INR. */
export async function setStoreCurrency(currency: string) {
  const { error } = await service.from("store_settings").update({ currency }).eq("id", true);
  if (error) throw error;
}

export async function orderPayment(orderId: string) {
  const { data, error } = await service.from("payments").select("provider, provider_ref, status, amount_cents, currency").eq("order_id", orderId).single();
  if (error) throw error;
  return data;
}
