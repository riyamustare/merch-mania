import type { Metadata } from "next";
import { Suspense } from "react";
import { CheckoutForm, type SavedAddress } from "@/components/checkout/checkout-form";
import { createClient } from "@/lib/supabase";

export const metadata: Metadata = { title: "Checkout", robots: { index: false } };

async function CheckoutForShopper() {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const uid = claims?.claims.sub ?? null;
  let addresses: SavedAddress[] = [];
  let contact: { email: string | null; phone: string | null } = { email: null, phone: null };
  if (uid) {
    const [{ data: rows }, { data: profile }] = await Promise.all([
      supabase.from("addresses")
        .select("id, label, full_name, phone, line1, line2, city, region, postal_code, country, is_default")
        .eq("profile_id", uid).order("is_default", { ascending: false }).order("created_at"),
      supabase.from("profiles").select("email, phone").eq("id", uid).single(),
    ]);
    addresses = rows ?? [];
    contact = { email: profile?.email ?? null, phone: profile?.phone ?? null };
  }
  return <CheckoutForm signedIn={uid !== null} addresses={addresses} contact={contact} />;
}

export default function CheckoutPage() {
  return (
    <main className="mx-auto max-w-5xl p-6">
      <h1 className="mb-6 text-2xl font-semibold">Checkout</h1>
      <Suspense fallback={<p className="text-muted-foreground" aria-busy="true">Loading checkout…</p>}>
        <CheckoutForShopper />
      </Suspense>
    </main>
  );
}
