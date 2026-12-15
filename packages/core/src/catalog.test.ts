import { describe, expect, it } from "vitest";
import { CACHE_TAGS, isCacheTag, normalizeTags } from "./cache-tags";
import { discountPercent, findVariant, optionAxes, priceLabel, stockLabel } from "./catalog";

const ID = "6d6582e7-aeab-456a-8092-ee530b2052b9";
const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;

describe("cache tags", () => {
  it("builds and recognises tags", () => {
    expect(CACHE_TAGS.product(ID)).toBe(`product:${ID}`);
    expect(isCacheTag(CACHE_TAGS.category(ID))).toBe(true);
    expect(isCacheTag("home")).toBe(true);
  });

  it("refuses anything outside the vocabulary", () => {
    for (const bad of ["", "product:", "product:not-a-uuid", "orders", `product:${ID} `, 42, null]) {
      expect(isCacheTag(bad)).toBe(false);
    }
  });

  it("dedupes, sorts and drops invalid tags", () => {
    expect(normalizeTags(["search", `product:${ID}`, "search", "bogus"])).toEqual([`product:${ID}`, "search"]);
  });

  it("collapses to a catalog flush when asked or when the list is large", () => {
    expect(normalizeTags(["home", "catalog"])).toEqual(["catalog"]);
    const many = Array.from({ length: 5 }, (_, i) => `category:${ID.slice(0, -1)}${String(i)}`);
    expect(normalizeTags(many, 3)).toEqual(["catalog"]);
  });
});

describe("catalog display helpers", () => {
  it("formats price ranges", () => {
    expect(priceLabel({ minCents: 999, maxCents: 999 }, fmt)).toBe("$9.99");
    expect(priceLabel({ minCents: 999, maxCents: null }, fmt)).toBe("$9.99");
    expect(priceLabel({ minCents: 999, maxCents: 1999 }, fmt)).toBe("from $9.99");
    expect(priceLabel({ minCents: null, maxCents: null }, fmt)).toBeNull();
  });

  it("computes real discounts only", () => {
    expect(discountPercent(750, 1000)).toBe(25);
    expect(discountPercent(1000, 1000)).toBeNull();
    expect(discountPercent(1000, 900)).toBeNull();
    expect(discountPercent(1000, null)).toBeNull();
    expect(discountPercent(1000, undefined)).toBeNull();
    expect(discountPercent(0, 0)).toBeNull();
  });

  it("labels stock", () => {
    expect(stockLabel("in_stock")).toBe("In stock");
    expect(stockLabel("low_stock", 3)).toBe("Only 3 left");
    expect(stockLabel("low_stock", null)).toBe("Low stock");
    expect(stockLabel("out_of_stock")).toBe("Out of stock");
  });

  const variants = [
    { id: "a", options: { size: "S", color: "Black" } },
    { id: "b", options: { size: "M", color: "Black" } },
    { id: "c", options: { size: "M", color: "White" } },
  ];

  it("derives option axes in first-seen order", () => {
    expect(optionAxes(variants)).toEqual({ size: ["S", "M"], color: ["Black", "White"] });
    expect(optionAxes([])).toEqual({});
  });

  it("finds the variant for a selection", () => {
    expect(findVariant(variants, { size: "M", color: "White" })?.id).toBe("c");
    expect(findVariant(variants, { size: "S", color: "White" })).toBeUndefined();
    expect(findVariant(variants, {})?.id).toBe("a");
  });
});
