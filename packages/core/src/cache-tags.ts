/**
 * Storefront cache tags. The same vocabulary is produced by the database
 * (supabase/migrations/*_catalog_storefront.sql, product_revalidation_tags)
 * and consumed by the storefront's cached reads and its /api/revalidate route.
 *
 *   catalog         every catalog cache entry (bulk flush)
 *   product:<id>    product page and anything that shows that product
 *   category:<id>   category listing and header
 *   categories      category navigation
 *   home, search, content, settings
 */
export const CACHE_TAGS = {
  catalog: "catalog",
  categories: "categories",
  home: "home",
  search: "search",
  content: "content",
  settings: "settings",
  product: (id: string) => `product:${id}`,
  category: (id: string) => `category:${id}`,
} as const;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TAG_PATTERN = new RegExp(`^(?:catalog|categories|home|search|content|settings|(?:product|category):${UUID})$`);

/** True for tags the storefront knows; anything else is refused by /api/revalidate. */
export function isCacheTag(value: unknown): value is string {
  return typeof value === "string" && TAG_PATTERN.test(value);
}

/**
 * Validates and de-duplicates a tag list. When the list is large, a single
 * `catalog` flush is cheaper than revalidating hundreds of tags one by one.
 */
export function normalizeTags(tags: readonly unknown[], max = 200): string[] {
  const valid = [...new Set(tags.filter(isCacheTag))];
  if (valid.includes(CACHE_TAGS.catalog) || valid.length > max) return [CACHE_TAGS.catalog];
  return valid.sort();
}
