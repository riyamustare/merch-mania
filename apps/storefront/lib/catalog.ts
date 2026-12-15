import "server-only";
import { CACHE_TAGS } from "@ecom/core";
import { createPublicClient } from "@ecom/db/server";
import {
  catalogFacets,
  catalogSearchParams,
  PAGE_SIZE,
  productDetail,
  productList,
  searchSuggestions,
  sitemapEntries,
  type CatalogFacets,
  type CatalogQuery,
  type ProductDetail,
  type ProductList,
  type SearchSuggestion,
} from "@ecom/validation";
import { cacheLife, cacheTag } from "next/cache";

/*
 * Every storefront catalog read goes through these `use cache` functions.
 * Entries are tagged with the vocabulary in @ecom/core (cache-tags.ts), the same
 * tags the database queues when catalog rows change, so a cache hit never
 * touches Postgres and a change is visible within seconds.
 */

export interface Category {
  id: string;
  parent_id: string | null;
  name: string;
  slug: string;
  description: string;
  sort_order: number;
}

export interface StoreInfo {
  storeName: string;
  currency: string;
}

const db = () => createPublicClient();

function fail(what: string, message: string): never {
  throw new Error(`[catalog] ${what} failed: ${message}`);
}

export async function getStoreInfo(): Promise<StoreInfo> {
  "use cache";
  cacheLife("catalog");
  cacheTag(CACHE_TAGS.settings);
  const { data, error } = await db().from("store_settings").select("store_name, currency").single();
  if (error) fail("store settings", error.message);
  return { storeName: data.store_name, currency: data.currency };
}

export async function getCategories(): Promise<Category[]> {
  "use cache";
  cacheLife("catalog");
  cacheTag(CACHE_TAGS.catalog, CACHE_TAGS.categories);
  const { data, error } = await db()
    .from("categories")
    .select("id, parent_id, name, slug, description, sort_order")
    .eq("is_active", true)
    .order("sort_order")
    .order("name");
  if (error) fail("categories", error.message);
  return data;
}

export async function getCategory(slug: string): Promise<{ category: Category; parent: Category | null; children: Category[] } | null> {
  const all = await getCategories();
  const category = all.find((c) => c.slug === slug);
  if (!category) return null;
  return {
    category,
    parent: all.find((c) => c.id === category.parent_id) ?? null,
    children: all.filter((c) => c.parent_id === category.id),
  };
}

/** Category listing or search results. `query` must come from parseCatalogParams (normalised = stable cache key). */
export async function listProducts(query: CatalogQuery, categoryId: string | null): Promise<ProductList | null> {
  "use cache";
  if (query.query) {
    cacheLife("search");
    cacheTag(CACHE_TAGS.catalog, CACHE_TAGS.search);
  } else {
    cacheLife("catalog");
    cacheTag(CACHE_TAGS.catalog, categoryId ? CACHE_TAGS.category(categoryId) : CACHE_TAGS.home);
  }
  const { data, error } = await db().rpc("catalog_products", {
    p_category_slug: query.categorySlug ?? undefined,
    p_query: query.query ?? undefined,
    p_brands: query.brands.length ? query.brands : undefined,
    p_options: Object.keys(query.options).length ? query.options : undefined,
    p_price_min: query.priceMinCents ?? undefined,
    p_price_max: query.priceMaxCents ?? undefined,
    p_in_stock: query.inStock,
    p_sort: query.sort,
    p_limit: PAGE_SIZE,
    p_offset: (query.page - 1) * PAGE_SIZE,
  });
  if (error) fail(`listing ${catalogSearchParams(query).toString()}`, error.message);
  return data === null ? null : productList.parse(data);
}

export async function getFacets(categorySlug: string, categoryId: string): Promise<CatalogFacets | null> {
  "use cache";
  cacheLife("catalog");
  cacheTag(CACHE_TAGS.catalog, CACHE_TAGS.category(categoryId));
  const { data, error } = await db().rpc("catalog_facets", { p_category_slug: categorySlug });
  if (error) fail("facets", error.message);
  return data === null ? null : catalogFacets.parse(data);
}

export async function getProduct(slug: string): Promise<ProductDetail | null> {
  "use cache";
  cacheTag(CACHE_TAGS.catalog);
  const { data, error } = await db().rpc("catalog_product", { p_slug: slug });
  if (error) fail(`product ${slug}`, error.message);
  if (data === null) {
    // A product may appear under this slug later (new or renamed); don't remember the miss for long.
    cacheLife("minutes");
    return null;
  }
  const product = productDetail.parse(data);
  cacheLife("catalog");
  cacheTag(CACHE_TAGS.product(product.id));
  return product;
}

export async function getSuggestions(q: string): Promise<SearchSuggestion[]> {
  "use cache";
  cacheLife("search");
  cacheTag(CACHE_TAGS.catalog, CACHE_TAGS.search);
  const { data, error } = await db().rpc("search_suggestions", { p_query: q, p_limit: 6 });
  if (error) fail("suggestions", error.message);
  return searchSuggestions.parse(data);
}

export async function getSitemapEntries() {
  "use cache";
  cacheLife("catalog");
  cacheTag(CACHE_TAGS.catalog);
  const { data, error } = await db().rpc("catalog_sitemap");
  if (error) fail("sitemap", error.message);
  return sitemapEntries.parse(data);
}
