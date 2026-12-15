import type { Cents } from "./money";

export type StockStatus = "in_stock" | "low_stock" | "out_of_stock";

export interface PriceRange {
  minCents: Cents | null;
  maxCents: Cents | null;
}

/** "from $X" when variants differ in price, "$X" when they don't, null when unpriced. */
export function priceLabel(range: PriceRange, format: (cents: Cents) => string): string | null {
  if (range.minCents === null) return null;
  if (range.maxCents === null || range.maxCents === range.minCents) return format(range.minCents);
  return `from ${format(range.minCents)}`;
}

/** Whole-percent discount for a strike-through price; null unless it's a real reduction. */
export function discountPercent(priceCents: Cents, compareAtCents: Cents | null | undefined): number | null {
  if (compareAtCents === null || compareAtCents === undefined || compareAtCents <= priceCents || compareAtCents === 0) return null;
  return Math.round(((compareAtCents - priceCents) / compareAtCents) * 100);
}

export function stockLabel(status: StockStatus, left?: number | null): string {
  switch (status) {
    case "in_stock":
      return "In stock";
    case "low_stock":
      return left ? `Only ${left} left` : "Low stock";
    case "out_of_stock":
      return "Out of stock";
  }
}

export interface VariantOptionSource {
  id: string;
  options: Record<string, string>;
}

/**
 * Option axes in display order, e.g. { size: ["S","M"], color: ["Black"] },
 * keeping the order values first appear in (variants are pre-sorted).
 */
export function optionAxes(variants: readonly VariantOptionSource[]): Record<string, string[]> {
  const axes: Record<string, string[]> = {};
  for (const v of variants) {
    for (const [key, value] of Object.entries(v.options)) {
      const values = (axes[key] ??= []);
      if (!values.includes(value)) values.push(value);
    }
  }
  return axes;
}

/** The variant matching every selected option, if any. */
export function findVariant<T extends VariantOptionSource>(
  variants: readonly T[],
  selected: Readonly<Record<string, string>>,
): T | undefined {
  return variants.find((v) => Object.entries(selected).every(([k, val]) => v.options[k] === val));
}
