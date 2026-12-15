import type { AuthMethodImpact, AuthSettings } from "@ecom/core";
import type { Metadata } from "next";
import { Forbidden } from "@/components/forbidden";
import { can, requireStaff } from "@/lib/staff";
import { createClient } from "@/lib/supabase";
import { AuthSettingsForm } from "./auth-settings-form";

export const metadata: Metadata = { title: "Authentication settings" };

export default async function AuthSettingsPage() {
  const staff = await requireStaff();
  if (!can(staff, "settings.auth")) return <Forbidden permission="settings.auth" />;

  const supabase = await createClient();
  const [{ data: row, error }, { data: impactRaw, error: impactError }] = await Promise.all([
    supabase.from("auth_settings").select("*").single(),
    supabase.rpc("auth_method_impact"),
  ]);
  if (error || impactError) throw new Error(error?.message ?? impactError?.message);

  const i = impactRaw as Record<string, number>;
  const impact: AuthMethodImpact = {
    totalCustomers: i.total_customers ?? 0,
    emailCapable: i.email_capable ?? 0,
    phoneCapable: i.phone_capable ?? 0,
    emailOnly: i.email_only ?? 0,
    phoneOnly: i.phone_only ?? 0,
    both: i.both ?? 0,
  };
  const current: AuthSettings = {
    emailEnabled: row.email_enabled,
    phoneEnabled: row.phone_enabled,
    emailSignupEnabled: row.email_signup_enabled,
    phoneSignupEnabled: row.phone_signup_enabled,
    signupEnabled: row.signup_enabled,
    requireEmailVerification: row.require_email_verification,
    requirePhoneVerification: row.require_phone_verification,
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Customer authentication</h1>
        <p className="text-sm text-muted-foreground">
          {impact.totalCustomers.toLocaleString("en-US")} customers · {impact.both.toLocaleString("en-US")} have both email and phone linked.
        </p>
      </header>
      {/* key: reset local form state after a successful save re-renders with new values */}
      <AuthSettingsForm key={JSON.stringify(current)} current={current} impact={impact} />
    </div>
  );
}
