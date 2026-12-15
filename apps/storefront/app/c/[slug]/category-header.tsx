import Link from "next/link";
import type { Category } from "@/lib/catalog";

export function CategoryHeader({ category, parent, subcategories }: { category: Category; parent: Category | null; subcategories: Category[] }) {
  return (
    <header className="mb-6 space-y-3">
      <nav aria-label="Breadcrumb" className="text-sm text-muted-foreground">
        <ol className="flex gap-2">
          <li><Link href="/" className="hover:underline">Home</Link></li>
          {parent && (
            <li className="before:mr-2 before:content-['/']">
              <Link href={`/c/${parent.slug}`} className="hover:underline">{parent.name}</Link>
            </li>
          )}
          <li className="before:mr-2 before:content-['/']" aria-current="page">{category.name}</li>
        </ol>
      </nav>
      <h1 className="text-2xl font-semibold">{category.name}</h1>
      {category.description && <p className="text-muted-foreground">{category.description}</p>}
      {subcategories.length > 0 && (
        <ul className="flex flex-wrap gap-2 text-sm" aria-label="Subcategories">
          {subcategories.map((c) => (
            <li key={c.id}>
              <Link href={`/c/${c.slug}`} className="inline-block rounded-full border border-border px-3 py-1 hover:bg-muted">{c.name}</Link>
            </li>
          ))}
        </ul>
      )}
    </header>
  );
}
