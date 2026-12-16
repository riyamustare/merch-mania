import { Button } from "@ecom/ui";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { signOut } from "@/app/actions/auth";
import { LinkEmailForm, LinkPhoneForm } from "@/components/account/link-forms";
import { SetPasswordForm } from "@/components/auth/password-forms";
import { createClient } from "@/lib/supabase";

export const metadata: Metadata = { title: "Your account", robots: { index: false } };

function Status({ ok }: { ok: boolean }) {
  return <span className={ok ? "text-green-700" : "text-amber-700"}>{ok ? "Verified" : "Not verified"}</span>;
}

export default async function AccountPage() {
  const supabase = await createClient();
  // getUser() asks the Auth server (authoritative, includes pending changes).
  const { data, error } = await supabase.auth.getUser();
  if (error) redirect("/login?next=/account");
  const user = data.user;
  const email = user.email || null;
  const phone = user.phone ? `+${user.phone.replace(/^\+/, "")}` : null;
  const { data: profile } = await supabase.from("profiles").select("full_name").eq("id", user.id).single();

  return (
    <main className="mx-auto max-w-2xl space-y-8 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Hi{profile?.full_name ? `, ${profile.full_name}` : ""}</h1>
        <form action={signOut}>
          <Button type="submit" variant="outline">Sign out</Button>
        </form>
      </header>

      <nav aria-label="Account" className="flex gap-4 text-sm">
        <Link href="/account/orders" className="underline">Your orders</Link>
        <Link href="/account/addresses" className="underline">Addresses & delivery</Link>
      </nav>

      <section aria-labelledby="sign-in-methods" className="space-y-4 rounded-md border border-border p-4">
        <h2 id="sign-in-methods" className="text-lg font-medium">Sign-in methods</h2>
        <p className="text-sm text-muted-foreground">
          Linking both an email and a phone number means you can still sign in if one method is unavailable.
        </p>
        <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
          <dt className="font-medium">Email</dt>
          <dd data-testid="account-email">
            {email ? <>{email} · <Status ok={Boolean(user.email_confirmed_at)} /></> : "Not linked"}
            {user.new_email && <span className="block text-muted-foreground">Pending confirmation: {user.new_email}</span>}
          </dd>
          <dt className="font-medium">Phone</dt>
          <dd data-testid="account-phone">{phone ? <>{phone} · <Status ok={Boolean(user.phone_confirmed_at)} /></> : "Not linked"}</dd>
        </dl>
        <div className="grid gap-6 md:grid-cols-2">
          <div>
            <h3 className="mb-2 text-sm font-medium">{phone ? "Change phone" : "Add a phone number"}</h3>
            <LinkPhoneForm current={phone} />
          </div>
          <div>
            <h3 className="mb-2 text-sm font-medium">{email ? "Change email" : "Add an email"}</h3>
            <LinkEmailForm current={email} />
          </div>
        </div>
      </section>

      {email && (
        <section aria-labelledby="password" className="space-y-4 rounded-md border border-border p-4">
          <h2 id="password" className="text-lg font-medium">Password</h2>
          <p className="text-sm text-muted-foreground">Used to sign in with your email address.</p>
          <SetPasswordForm />
        </section>
      )}
    </main>
  );
}
