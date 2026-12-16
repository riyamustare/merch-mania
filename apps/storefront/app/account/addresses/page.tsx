import { Button } from "@ecom/ui";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { deleteAddress, makeDefaultAddress, setPreferredDelivery } from "@/app/actions/addresses";
import { AddressForm } from "@/components/account/address-form";
import { createClient } from "@/lib/supabase";

export const metadata: Metadata = { title: "Addresses & delivery", robots: { index: false } };

export default async function AddressesPage() {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const uid = claims?.claims.sub;
  if (!uid) redirect("/login?next=/account/addresses");
  const [{ data: addresses }, { data: profile }, { data: methods }] = await Promise.all([
    supabase.from("addresses").select("id, label, full_name, line1, line2, city, region, postal_code, country, is_default")
      .eq("profile_id", uid).order("is_default", { ascending: false }).order("created_at"),
    supabase.from("profiles").select("preferred_delivery_method_id").eq("id", uid).single(),
    supabase.from("delivery_methods").select("id, name").eq("is_active", true).order("sort_order"),
  ]);

  return (
    <main className="mx-auto max-w-2xl space-y-8 p-6">
      <p><Link href="/account" className="text-sm underline">← Account</Link></p>
      <h1 className="text-2xl font-semibold">Addresses & delivery</h1>

      <section aria-labelledby="pref-h" className="space-y-3 rounded-md border border-border p-4">
        <h2 id="pref-h" className="text-lg font-medium">Preferred delivery method</h2>
        <p className="text-sm text-muted-foreground">Selected first at checkout whenever it's available for your order.</p>
        <form action={setPreferredDelivery} className="flex gap-2">
          <select name="methodId" defaultValue={profile?.preferred_delivery_method_id ?? ""} className="rounded-md border border-border bg-background px-2 py-1.5 text-sm" aria-label="Preferred delivery method">
            <option value="">No preference</option>
            {(methods ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <Button type="submit" variant="outline">Save</Button>
        </form>
      </section>

      <section aria-labelledby="saved-h" className="space-y-3">
        <h2 id="saved-h" className="text-lg font-medium">Saved addresses</h2>
        {(addresses ?? []).length === 0 && <p className="text-sm text-muted-foreground">No saved addresses yet.</p>}
        <ul className="space-y-2">
          {(addresses ?? []).map((a) => (
            <li key={a.id} className="flex items-start justify-between gap-4 rounded-md border border-border p-3 text-sm" data-testid="saved-address">
              <span>
                <span className="font-medium">{a.label || a.full_name}</span>{a.is_default && <span className="ml-2 text-xs text-muted-foreground">Default</span>}
                <span className="block text-muted-foreground">{[a.line1, a.line2, a.city, a.region, a.postal_code, a.country].filter(Boolean).join(", ")}</span>
              </span>
              <span className="flex gap-2">
                {!a.is_default && (
                  <form action={makeDefaultAddress}><input type="hidden" name="id" value={a.id} /><button type="submit" className="underline">Make default</button></form>
                )}
                <form action={deleteAddress}><input type="hidden" name="id" value={a.id} /><button type="submit" className="text-destructive underline">Delete</button></form>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="new-h" className="space-y-3 rounded-md border border-border p-4">
        <h2 id="new-h" className="text-lg font-medium">Add an address</h2>
        <AddressForm />
      </section>
    </main>
  );
}
