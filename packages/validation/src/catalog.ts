import { z } from "zod";

// -----------------------------------------------------------------------------
// Listing / search URL parameters
// -----------------------------------------------------------------------------

export const CATALOG_SORTS = ["newest", "price_asc", "price_desc", "title", "relevance"] as const;
export type CatalogSort = (typeof CATALOG_SORTS)[number];

/** Option keys we filter on (variant `options` jsonb keys). */
export const FILTER_OPTION_KEYS = ["size", "color"] as const;

export const PAGE_SIZE = 24;
export const MAX_PAGE = 200;

/**
 * Normalised arguments for `catalog_products`. Arrays are sorted and de-duplicated
 * so equivalent URLs (`?size=M&size=S` / `?size=S&size=M`) share one cache entry.
 */
export interface CatalogQuery {
  categorySlug: string | null;
  query: string | null;
  brands: string[];
  options: Record<string, string[]>;
  priceMinCents: number | null;
  priceMaxCents: number | null;
  inStock: boolean;
  sort: CatalogSort;
  page: number;
}

type RawParams = Record<string, string | string[] | undefined>;

const list = (v: string | string[] | undefined): string[] =>
  [...new Set((Array.isArray(v) ? v : v === undefined ? [] : [v]).map((s) => s.trim()).filter((s) => s.length > 0 && s.length <= 60))]
    .sort()
    .slice(0, 20);

/** First value; empty strings (blank form fields like `min=`) count as absent. */
const one = (v: string | string[] | undefined): string | undefined => {
  const first = Array.isArray(v) ? v[0] : v;
  return first === undefined || first.trim() === "" ? undefined : first;
};

/** Whole currency units in the URL (`?min=10`), cents in the query. */
const priceParam = z.coerce.number().min(0).max(1_000_000).transform((n) => Math.round(n * 100));
const pageParam = z.coerce.number().int().min(1).max(MAX_PAGE);
const sortParam = z.enum(CATALOG_SORTS);
export const searchQuery = z.string().trim().max(100);
export const categorySlug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(120);

/**
 * Parses untrusted URL search params into a cache-key-stable query. Invalid
 * values are dropped rather than erroring, so a mangled URL still renders.
 */
export function parseCatalogParams(raw: RawParams, ctx: { categorySlug?: string | null } = {}): CatalogQuery {
  const q = searchQuery.safeParse(one(raw.q) ?? "");
  const query = q.success && q.data.length > 0 ? q.data : null;
  const sort = sortParam.safeParse(one(raw.sort));
  const page = pageParam.safeParse(one(raw.page));
  const min = priceParam.safeParse(one(raw.min));
  const max = priceParam.safeParse(one(raw.max));

  const options: Record<string, string[]> = {};
  for (const key of FILTER_OPTION_KEYS) {
    const values = list(raw[key]);
    if (values.length > 0) options[key] = values;
  }

  let priceMinCents = min.success ? min.data : null;
  let priceMaxCents = max.success ? max.data : null;
  if (priceMinCents !== null && priceMaxCents !== null && priceMinCents > priceMaxCents) {
    [priceMinCents, priceMaxCents] = [priceMaxCents, priceMinCents];
  }

  return {
    categorySlug: ctx.categorySlug ?? null,
    query,
    brands: list(raw.brand),
    options,
    priceMinCents,
    priceMaxCents,
    inStock: one(raw.in_stock) === "1",
    sort: sort.success ? (sort.data === "relevance" && !query ? "newest" : sort.data) : query ? "relevance" : "newest",
    page: page.success ? page.data : 1,
  };
}

/** Inverse of parseCatalogParams: the canonical query string for a query (for links). */
export function catalogSearchParams(q: CatalogQuery, overrides: Partial<CatalogQuery> = {}): URLSearchParams {
  const merged = { ...q, ...overrides };
  const sp = new URLSearchParams();
  if (merged.query) sp.set("q", merged.query);
  for (const b of merged.brands) sp.append("brand", b);
  for (const [k, values] of Object.entries(merged.options)) for (const v of values) sp.append(k, v);
  if (merged.priceMinCents !== null) sp.set("min", String(merged.priceMinCents / 100));
  if (merged.priceMaxCents !== null) sp.set("max", String(merged.priceMaxCents / 100));
  if (merged.inStock) sp.set("in_stock", "1");
  const defaultSort = merged.query ? "relevance" : "newest";
  if (merged.sort !== defaultSort) sp.set("sort", merged.sort);
  if (merged.page > 1) sp.set("page", String(merged.page));
  return sp;
}

/** URLSearchParams → the record shape parseCatalogParams takes (repeated keys become arrays). */
export function rawParams(sp: URLSearchParams): RawParams {
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(sp.keys())) {
    const all = sp.getAll(key);
    out[key] = all.length === 1 ? (all[0] as string) : all;
  }
  return out;
}

/** Longest listing key accepted (keeps cache keys and path segments bounded). */
export const MAX_LISTING_KEY = 512;

/**
 * Cache key for a filtered/search listing: the canonical query string. Every
 * spelling of the same query (param order, duplicates, blank fields, junk
 * values) maps to one key, so it maps to one cached page. Null when nothing
 * meaningful is left (the caller then serves the default view).
 */
export function listingKey(raw: RawParams, ctx: { categorySlug?: string | null } = {}): string | null {
  const key = catalogSearchParams(parseCatalogParams(raw, ctx)).toString();
  return key && key.length <= MAX_LISTING_KEY ? key : null;
}

/**
 * Inverse of listingKey for a route param. Returns null unless the key is
 * already canonical, so the internal routes can't be used to create aliases.
 */
export function parseListingKey(key: string, ctx: { categorySlug?: string | null } = {}): CatalogQuery | null {
  if (key.length > MAX_LISTING_KEY * 3) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(key);
  } catch {
    return null;
  }
  const raw = rawParams(new URLSearchParams(decoded));
  if (listingKey(raw, ctx) !== decoded) return null;
  return parseCatalogParams(raw, ctx);
}

export function hasFilters(q: CatalogQuery): boolean {
  return q.brands.length > 0 || Object.keys(q.options).length > 0 || q.priceMinCents !== null || q.priceMaxCents !== null || q.inStock;
}

// -----------------------------------------------------------------------------
// Database responses (catalog RPCs). Parsed at the boundary so a schema change
// fails loudly in one place instead of rendering `undefined`.
// -----------------------------------------------------------------------------

const centsOrNull = z.number().int().nullable();

export const catalogImage = z.object({
  path: z.string(),
  alt: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
});
export type CatalogImage = z.infer<typeof catalogImage>;

export const productCard = z.object({
  id: z.uuid(),
  slug: z.string(),
  title: z.string(),
  brand: z.string().nullable(),
  price_min_cents: centsOrNull,
  price_max_cents: centsOrNull,
  compare_at_cents: centsOrNull,
  in_stock: z.boolean(),
  image: catalogImage.nullable(),
});
export type ProductCard = z.infer<typeof productCard>;

export const productList = z.object({
  total: z.number().int(),
  items: z.array(productCard),
  limit: z.number().int(),
  offset: z.number().int(),
  fuzzy: z.boolean(),
});
export type ProductList = z.infer<typeof productList>;

const facetValue = z.object({ value: z.string(), count: z.number().int() });
export const catalogFacets = z.object({
  brands: z.array(facetValue),
  options: z.record(z.string(), z.array(facetValue)),
  price_min_cents: centsOrNull,
  price_max_cents: centsOrNull,
});
export type CatalogFacets = z.infer<typeof catalogFacets>;

export const productVariant = z.object({
  id: z.uuid(),
  sku: z.string(),
  title: z.string(),
  options: z.record(z.string(), z.string()),
  price_cents: z.number().int(),
  compare_at_cents: centsOrNull,
});
export type ProductVariant = z.infer<typeof productVariant>;

export const productDetail = z.object({
  id: z.uuid(),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  brand: z.string().nullable(),
  seo_title: z.string().nullable(),
  seo_description: z.string().nullable(),
  price_min_cents: centsOrNull,
  price_max_cents: centsOrNull,
  in_stock: z.boolean(),
  updated_at: z.string(),
  variants: z.array(productVariant),
  images: z.array(catalogImage),
  breadcrumbs: z.array(z.object({ name: z.string(), slug: z.string() })),
});
export type ProductDetail = z.infer<typeof productDetail>;

export const variantAvailability = z.object({
  id: z.uuid(),
  price_cents: z.number().int(),
  compare_at_cents: centsOrNull,
  status: z.enum(["in_stock", "low_stock", "out_of_stock"]),
  left: z.number().int().nullable(),
});
export const productAvailability = z.array(variantAvailability);
export type VariantAvailability = z.infer<typeof variantAvailability>;

export const searchSuggestion = z.object({
  kind: z.enum(["product", "category"]),
  label: z.string(),
  slug: z.string(),
});
export const searchSuggestions = z.array(searchSuggestion);
export type SearchSuggestion = z.infer<typeof searchSuggestion>;

export const sitemapEntries = z.object({
  products: z.array(z.object({ slug: z.string(), updated_at: z.string() })),
  categories: z.array(z.object({ slug: z.string(), updated_at: z.string() })),
});

/** Body of POST /api/revalidate (storefront). */
export const revalidateRequest = z.object({
  tags: z.array(z.string().max(256)).min(1).max(1000),
  /** "stale": serve stale while refreshing (default). "expire": next request waits for fresh data. */
  mode: z.enum(["stale", "expire"]).default("stale"),
});
