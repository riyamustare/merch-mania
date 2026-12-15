import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SetPasswordForm } from "@/components/auth/password-forms";
import { getShopperClaims } from "@/lib/supabase";

export const metadata: Metadata = { title: "Choose a new password", robots: { index: false } };

// Reached through the recovery link (/auth/confirm signs the user in first).
export default async function ResetPasswordPage() {
  if (!(await getShopperClaims())) redirect("/login?error=link_invalid");
  return (
    <>
      <h1 className="text-2xl font-semibold">Choose a new password</h1>
      <SetPasswordForm next="/account" label="Update password" />
    </>
  );
}
