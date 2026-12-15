import { Alert, Button } from "@ecom/ui";
import type { Metadata } from "next";
import { startSso } from "@/app/actions/auth";
import { LoginForm } from "@/components/login-form";

export const metadata: Metadata = { title: "Sign in" };

const NOTICES: Record<string, { tone: "info" | "error"; text: string }> = {
  idle: { tone: "info", text: "You were signed out after a period of inactivity." },
  not_staff: { tone: "error", text: "This account has no admin access." },
  sso_failed: { tone: "error", text: "Single sign-on failed. Please try again." },
  sso_disabled: { tone: "error", text: "Single sign-on isn't enabled." },
  deactivated: { tone: "error", text: "Your admin access has been removed." },
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const notice = NOTICES[sp.reason ?? sp.error ?? ""];
  const sso = process.env.NEXT_PUBLIC_STAFF_SSO_PROVIDER;
  return (
    <>
      <h1 className="text-2xl font-semibold">Staff sign in</h1>
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <LoginForm />
      {(sso === "google" || sso === "azure") && (
        <form action={startSso}>
          <Button type="submit" variant="outline" className="w-full">
            Continue with {sso === "google" ? "Google Workspace" : "Microsoft"}
          </Button>
        </form>
      )}
    </>
  );
}
