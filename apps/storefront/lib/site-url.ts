/** Public origin for canonical URLs, sitemap and JSON-LD (static: safe in prerendered pages). */
export const SITE_URL = (process.env.SITE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

/** Placeholder param for generateStaticParams (Cache Components needs ≥1); always 404s. */
export const PLACEHOLDER_SLUG = "__shell__";

/** JSON for a <script type="application/ld+json">, safe against `</script>` injection. */
export function jsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
