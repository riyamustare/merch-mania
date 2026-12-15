import { catalogSearchParams, PAGE_SIZE, type CatalogQuery } from "@ecom/validation";

/**
 * Plain <a> links (crawlable, no JS), not next/link: category URLs with listing
 * params are rewritten by proxy.ts to a different route, which the client router
 * can't know about, so a client-side transition would reuse the static page.
 */
export function Pagination({ basePath, query, total }: { basePath: string; query: CatalogQuery; total: number }) {
  const pages = Math.min(Math.ceil(total / PAGE_SIZE), 200);
  if (pages <= 1) return null;
  const href = (page: number) => {
    const qs = catalogSearchParams(query, { page }).toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };
  const current = query.page;
  const window = [...new Set([1, current - 1, current, current + 1, pages])].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);

  return (
    <nav aria-label="Pagination" className="mt-10 flex flex-wrap items-center justify-center gap-1 text-sm">
      {current > 1 && (
        <a href={href(current - 1)} rel="prev" className="rounded-md px-3 py-2 hover:bg-muted">
          Previous
        </a>
      )}
      {window.map((p, i) => (
        <span key={p} className="flex items-center">
          {i > 0 && p - (window[i - 1] ?? p) > 1 && <span className="px-1 text-muted-foreground">…</span>}
          <a
            href={href(p)}
            aria-current={p === current ? "page" : undefined}
            className={p === current ? "rounded-md bg-primary px-3 py-2 text-primary-foreground" : "rounded-md px-3 py-2 hover:bg-muted"}
          >
            {p}
          </a>
        </span>
      ))}
      {current < pages && (
        <a href={href(current + 1)} rel="next" className="rounded-md px-3 py-2 hover:bg-muted">
          Next
        </a>
      )}
    </nav>
  );
}
