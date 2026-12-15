import { describe, expect, it } from "vitest";
import { catalogSearchParams, hasFilters, parseCatalogParams, productList, revalidateRequest, listingKey, parseListingKey, rawParams } from "./catalog";

describe("parseCatalogParams", () => {
  it("defaults", () => {
    const q = parseCatalogParams({});
    expect(q).toEqual({
      categorySlug: null, query: null, brands: [], options: {}, priceMinCents: null, priceMaxCents: null,
      inStock: false, sort: "newest", page: 1,
    });
    expect(hasFilters(q)).toBe(false);
  });

  it("normalises arrays so equivalent URLs share a cache key", () => {
    const a = parseCatalogParams({ size: ["M", "S", "M"], brand: ["Globex", "Acme"] });
    const b = parseCatalogParams({ size: ["S", "M"], brand: ["Acme", "Globex"] });
    expect(a).toEqual(b);
    expect(a.options).toEqual({ size: ["M", "S"] });
    expect(a.brands).toEqual(["Acme", "Globex"]);
  });

  it("converts prices to cents and swaps an inverted range", () => {
    const q = parseCatalogParams({ min: "50", max: "10.5" });
    expect(q.priceMinCents).toBe(1050);
    expect(q.priceMaxCents).toBe(5000);
  });

  it("drops invalid values instead of failing", () => {
    const q = parseCatalogParams({ min: "abc", max: "-3", page: "0", sort: "drop table", in_stock: "yes", colour: "x" });
    expect(q.priceMinCents).toBeNull();
    expect(q.priceMaxCents).toBeNull();
    expect(q.page).toBe(1);
    expect(q.sort).toBe("newest");
    expect(q.inStock).toBe(false);
    expect(q.options).toEqual({});
  });

  it("treats blank form fields as absent (not as 0)", () => {
    const q = parseCatalogParams({ min: "", max: " ", sort: "", page: "" });
    expect(q.priceMinCents).toBeNull();
    expect(q.priceMaxCents).toBeNull();
    expect(q.sort).toBe("newest");
    expect(q.page).toBe(1);
    expect(parseCatalogParams({ max: "0" }).priceMaxCents).toBe(0);
  });

  it("caps pages and value lists", () => {
    expect(parseCatalogParams({ page: "999999" }).page).toBe(1);
    expect(parseCatalogParams({ brand: Array.from({ length: 50 }, (_, i) => `b${String(i).padStart(2, "0")}`) }).brands).toHaveLength(20);
    expect(parseCatalogParams({ brand: "x".repeat(61) }).brands).toEqual([]);
  });

  it("uses relevance for searches, never without a query", () => {
    expect(parseCatalogParams({ q: "  mug " }).sort).toBe("relevance");
    expect(parseCatalogParams({ q: "mug" }).query).toBe("mug");
    expect(parseCatalogParams({ sort: "relevance" }).sort).toBe("newest");
    expect(parseCatalogParams({ q: "   " }).query).toBeNull();
    expect(parseCatalogParams({ q: "x".repeat(101) }).query).toBeNull();
  });

  it("round-trips through catalogSearchParams", () => {
    const raw = { q: "mug", brand: ["Acme"], size: ["S"], min: "5", max: "20", in_stock: "1", sort: "price_asc", page: "3" };
    const q = parseCatalogParams(raw);
    const sp = catalogSearchParams(q);
    expect(sp.toString()).toBe("q=mug&brand=Acme&size=S&min=5&max=20&in_stock=1&sort=price_asc&page=3");
    expect(parseCatalogParams(Object.fromEntries([...new Set(sp.keys())].map((k) => [k, sp.getAll(k)])))).toEqual(q);
    expect(catalogSearchParams(q, { page: 1, sort: "relevance" }).toString()).toBe("q=mug&brand=Acme&size=S&min=5&max=20&in_stock=1");
  });
});

describe("listing keys", () => {
  it("maps every spelling of a query to one canonical key", () => {
    const a = listingKey(rawParams(new URLSearchParams("size=M&brand=Globex&brand=Acme&min=&utm_source=x&size=M")));
    const b = listingKey(rawParams(new URLSearchParams("brand=Acme&size=M&brand=Globex")));
    expect(a).toBe("brand=Acme&brand=Globex&size=M");
    expect(b).toBe(a);
  });

  it("is null when nothing meaningful is left", () => {
    expect(listingKey(rawParams(new URLSearchParams("min=&sort=bogus&page=1&utm_source=x")))).toBeNull();
    expect(listingKey({ q: "x".repeat(100), brand: Array.from({ length: 20 }, (_, i) => `brand-${i}-${"y".repeat(40)}`) })).toBeNull();
  });

  it("round-trips through parseListingKey and rejects non-canonical keys", () => {
    const key = listingKey({ q: "wool scarf", sort: "price_asc", page: "2" });
    expect(key).toBe("q=wool+scarf&sort=price_asc&page=2");
    expect(parseListingKey(encodeURIComponent(key as string))?.query).toBe("wool scarf");
    expect(parseListingKey(encodeURIComponent("sort=price_asc&q=wool+scarf&page=2"))).toBeNull();
    expect(parseListingKey(encodeURIComponent("page=1"))).toBeNull();
    expect(parseListingKey("%E0%A4%A")).toBeNull();
  });
});

describe("response schemas", () => {
  it("parses a catalog_products result", () => {
    const parsed = productList.parse({
      total: 1, limit: 24, offset: 0, fuzzy: false,
      items: [{
        id: "6d6582e7-aeab-456a-8092-ee530b2052b9", slug: "mug", title: "Mug", brand: null,
        price_min_cents: 100, price_max_cents: 200, compare_at_cents: null, in_stock: true,
        image: { path: "a.webp", alt: "", width: 10, height: 10 },
      }],
    });
    expect(parsed.items[0]?.slug).toBe("mug");
  });

  it("validates revalidate requests", () => {
    expect(revalidateRequest.parse({ tags: ["home"] }).mode).toBe("stale");
    expect(revalidateRequest.safeParse({ tags: [] }).success).toBe(false);
    expect(revalidateRequest.safeParse({ tags: ["home"], mode: "nuke" }).success).toBe(false);
  });
});
