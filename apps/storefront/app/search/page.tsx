import type { Metadata } from "next";

/*
 * /search without a usable query. Queries are rewritten by proxy.ts to
 * ./r/[query] (cached per canonical query), so this page is fully static.
 */
export const metadata: Metadata = { title: "Search", robots: { index: false, follow: true } };

export default function SearchPage() {
  return (
    <main className="mx-auto max-w-6xl px-4 py-8">
      <h1 className="mb-6 text-2xl font-semibold">Search</h1>
      <p className="text-muted-foreground">Type what you&apos;re looking for in the search box above.</p>
    </main>
  );
}
