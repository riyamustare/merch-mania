import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { staffSignOut } from "@/app/actions/auth";
import { TotpChallenge, TotpEnrollment } from "@/components/mfa";
import { createClient } from "@/lib/supabase";

export const metadata: Metadata = { title: "Two-factor authentication" };

export default async function MfaPage() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims) redirect("/login");
  if (typeof claims.staff_role !== "string") {
    await supabase.auth.signOut({ scope: "local" });
    redirect("/login?error=not_staff");
  }
  if (claims.aal === "aal2") redirect("/");

  const { data: factors } = await supabase.auth.mfa.listFactors();
  // `totp` lists verified factors only (unverified ones are in `all`).
  const verified = factors?.totp[0];

  return (
    <>
      <h1 className="text-2xl font-semibold">Two-factor authentication</h1>
      {verified ? (
        <>
          <p className="text-sm text-muted-foreground">Enter the code from your authenticator app.</p>
          <TotpChallenge factorId={verified.id} />
        </>
      ) : (
        <TotpEnrollment />
      )}
      <form action={async () => { "use server"; await staffSignOut(); }}>
        <button type="submit" className="w-full text-center text-sm underline">Use a different account</button>
      </form>
    </>
  );
}
