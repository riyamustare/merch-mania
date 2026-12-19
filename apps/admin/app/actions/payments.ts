"use server";

import { configuredPaymentProviders } from "@ecom/server";
import { paymentSettings, type PaymentSettingsInput } from "@ecom/validation";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/admin-errors";
import { guardAction, rpcFailure } from "@/lib/rpc";
import { createClient } from "@/lib/supabase";

const GATEWAY_NAME = { stripe: "Stripe", razorpay: "Razorpay" } as const;
const GATEWAY_KEYS = { stripe: "STRIPE_SECRET_KEY", razorpay: "RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET" } as const;

/**
 * Settings → Payments (Owner-only, settings.payments). Switching the gateway
 * applies to new checkouts at once; existing orders keep refunding through the
 * gateway that charged them.
 */
export async function savePaymentSettings(input: unknown): Promise<ActionResult<PaymentSettingsInput>> {
  const g = await guardAction("settings.payments", paymentSettings, input, { fresh: true });
  if (!g.ok) return g;
  const s = g.data;
  if (s.cardEnabled && !configuredPaymentProviders()[s.cardProvider]) {
    return {
      ok: false,
      code: "gateway_not_configured",
      error: `${GATEWAY_NAME[s.cardProvider]} has no API keys yet. Set ${GATEWAY_KEYS[s.cardProvider]} for the storefront and admin apps, then switch.`,
    };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_update_payment_settings", {
    p_card_enabled: s.cardEnabled, p_card_provider: s.cardProvider, p_cod_enabled: s.codEnabled,
  });
  if (error) return rpcFailure(error);
  revalidatePath("/settings/payments");
  return {
    ok: true,
    data: s,
    message: s.cardEnabled ? `Saved. New checkouts now pay online with ${GATEWAY_NAME[s.cardProvider]}.` : "Saved. Online payment is off for new checkouts.",
  };
}
