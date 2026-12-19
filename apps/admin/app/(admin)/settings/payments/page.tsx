import { configuredPaymentProviders } from "@ecom/server";
import type { Metadata } from "next";
import { Forbidden } from "@/components/forbidden";
import { can, requireStaff } from "@/lib/staff";
import { createClient } from "@/lib/supabase";
import { PaymentSettingsForm } from "./payment-settings-form";

export const metadata: Metadata = { title: "Payment settings" };

export default async function PaymentSettingsPage() {
  const staff = await requireStaff();
  if (!can(staff, "settings.payments")) return <Forbidden permission="settings.payments" />;

  const supabase = await createClient();
  const { data, error } = await supabase.from("store_settings").select("card_enabled, card_provider, cod_enabled, currency").single();
  if (error) throw new Error(error.message);

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Payments</h1>
        <p className="text-sm text-muted-foreground">
          Choose the gateway new checkouts use. Orders already placed keep their own gateway, so their refunds still work after you switch.
        </p>
      </header>
      <PaymentSettingsForm
        current={{
          cardEnabled: data.card_enabled,
          cardProvider: data.card_provider === "razorpay" ? "razorpay" : "stripe",
          codEnabled: data.cod_enabled,
        }}
        configured={configuredPaymentProviders()}
        currency={data.currency}
      />
    </div>
  );
}
