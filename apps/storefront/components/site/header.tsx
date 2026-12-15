import Link from "next/link";
import { getCategories, getStoreInfo } from "@/lib/catalog";
import { SearchBox } from "./search-box";

/**
 * Site header. Only cached catalog data and no cookies, so it's part of every
 * page's static shell. (Signed-in state lives on /account, not here.)
 */
export async function SiteHeader() {
  const [store, categories] = await Promise.all([getStoreInfo(), getCategories()]);
  const top = categories.filter((c) => c.parent_id === null);

  return (
    <header className="border-b border-border">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
        <Link href="/" className="text-lg font-semibold">{store.storeName}</Link>
        <div className="order-3 w-full sm:order-none sm:w-auto sm:flex-1">
          <SearchBox />
        </div>
        <Link href="/account" className="ml-auto text-sm hover:underline sm:ml-0">Account</Link>
      </div>
      <nav aria-label="Categories" className="mx-auto max-w-6xl overflow-x-auto px-4">
        <ul className="flex gap-5 whitespace-nowrap pb-2 text-sm">
          {top.map((c) => (
            <li key={c.id}>
              <Link href={`/c/${c.slug}`} className="hover:underline">{c.name}</Link>
            </li>
          ))}
        </ul>
      </nav>
    </header>
  );
}

export function SiteFooter({ storeName }: { storeName: string }) {
  return (
    <footer className="mt-16 border-t border-border">
      <div className="mx-auto max-w-6xl px-4 py-8 text-sm text-muted-foreground">© {storeName}</div>
    </footer>
  );
}
