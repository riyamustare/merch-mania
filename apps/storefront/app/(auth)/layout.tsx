import { Suspense, type ReactNode } from "react";

/*
 * Auth pages read live auth settings (Redis → Postgres) per request, so they
 * render inside Suspense: the site shell is static, the form streams in.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex max-w-sm flex-col justify-center gap-6 px-6 py-12">
      <Suspense fallback={<p className="text-sm text-muted-foreground" aria-busy="true">Loading…</p>}>{children}</Suspense>
    </main>
  );
}
