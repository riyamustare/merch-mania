/**
 * Cart pricing: group prices, discounts, tax, totals. Same rules as
 * `private.evaluate_discounts()` / `private.compute_quote()` in
 * supabase/migrations/20261215001100_cart_checkout.sql (the authority at
 * checkout), tested against the same scenarios as the pgTAP suite.
 *
 * Discounts: candidates are every active automatic discount plus the entered
 * code. A candidate applies when it is inside its date window, the customer's
 * group is eligible, the cart subtotal reaches the minimum, usage limits allow
 * it and at least one line is eligible. All stackable item discounts apply; of
 * the non-stackable ones only the largest (ties: the entered code, then the
 * oldest). Free-shipping discounts always combine. Discounts are applied in that
 * order to what is left of each line, so they never exceed the subtotal.
 */
import { allocate, applyBps, type Cents } from "./money";

export type DiscountType = "percent" | "fixed" | "free_shipping" | "bxgy";

export interface BxgyConfig {
  buyQty?: number;
  getQty?: number;
  getPercentBps?: number;
}

export interface Discount {
  id: string;
  /** null = automatic */
  code: string | null;
  title: string;
  type: DiscountType;
  /** percent: basis points; fixed: cents; ignored otherwise */
  value: number;
  config: BxgyConfig;
  minSubtotalCents: Cents;
  startsAt: Date | null;
  endsAt: Date | null;
  usageLimit: number | null;
  usageCount: number;
  perCustomerLimit: number | null;
  eligibleGroupIds: readonly string[] | null;
  eligibleProductIds: readonly string[] | null;
  /** Expanded by the caller to include child categories. */
  eligibleCategoryIds: readonly string[] | null;
  stackable: boolean;
  isActive: boolean;
  createdAt: Date;
}

export interface PricedLine {
  variantId: string;
  productId: string;
  /** Categories the product belongs to (for category-scoped discounts). */
  categoryIds?: readonly string[];
  unitPriceCents: Cents;
  qty: number;
}

export type DiscountCodeStatus =
  | "applied" | "invalid" | "expired" | "not_eligible" | "min_subtotal" | "exhausted" | "limit_reached" | "not_combinable";

export interface DiscountContext {
  now: Date;
  groupId: string | null;
  code: string | null;
  /** Redemptions so far by this customer, per discount id (per-customer limits). */
  customerRedemptions?: Readonly<Record<string, number>>;
}

export interface AppliedDiscount {
  id: string;
  code: string | null;
  title: string;
  type: DiscountType;
  amountCents: Cents;
}

export interface DiscountResult {
  applied: AppliedDiscount[];
  freeShipping: boolean;
  discountCents: Cents;
  /** Per-line discount, keyed by variant id. */
  lineDiscounts: Record<string, Cents>;
  code: string | null;
  codeStatus: DiscountCodeStatus | null;
}

/** Customer group price: list price less the group's percentage, rounded half up. */
export function groupPrice(listCents: Cents, groupPercent: number): Cents {
  return listCents - applyBps(listCents, Math.round(groupPercent * 100));
}

export function normaliseCode(code: string | null | undefined): string | null {
  const c = (code ?? "").trim().toUpperCase();
  return c === "" ? null : c;
}

/** Per-line amounts of one discount against base line amounts. */
export function discountLineAmounts(
  type: DiscountType,
  value: number,
  config: BxgyConfig,
  eligible: readonly boolean[],
  unit: readonly Cents[],
  qty: readonly number[],
  base: readonly Cents[],
): Cents[] {
  const weights = base.map((b, i) => (eligible[i] ? b : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  if (type === "percent") return allocate(applyBps(total, Math.min(value, 10_000)), weights);
  if (type === "fixed") return allocate(Math.min(value, total), weights);
  if (type === "bxgy") {
    const buy = Math.max(config.buyQty ?? 1, 1);
    const get = Math.max(config.getQty ?? 1, 1);
    const bps = Math.min(Math.max(config.getPercentBps ?? 10_000, 0), 10_000);
    const units: { line: number; price: Cents }[] = [];
    unit.forEach((price, line) => {
      if (eligible[line]) for (let k = 0; k < (qty[line] ?? 0); k++) units.push({ line, price });
    });
    // Most expensive first; in every full group of buy+get units the last `get` are discounted.
    units.sort((a, b) => b.price - a.price || a.line - b.line);
    const group = buy + get;
    const fullUnits = Math.floor(units.length / group) * group;
    const out = base.map(() => 0);
    units.forEach((u, pos) => {
      if (pos % group >= buy && pos < fullUnits) out[u.line] = (out[u.line] ?? 0) + applyBps(u.price, bps);
    });
    return out.map((v, i) => Math.min(v, Math.max(base[i] ?? 0, 0)));
  }
  return base.map(() => 0);
}

function rejection(d: Discount, subtotal: Cents, ctx: DiscountContext): DiscountCodeStatus | null {
  if (!d.isActive || (d.startsAt && d.startsAt > ctx.now)) return "invalid";
  if (d.endsAt && d.endsAt <= ctx.now) return "expired";
  if (d.eligibleGroupIds && (!ctx.groupId || !d.eligibleGroupIds.includes(ctx.groupId))) return "not_eligible";
  if (subtotal < d.minSubtotalCents) return "min_subtotal";
  if (d.usageLimit !== null && d.usageCount >= d.usageLimit) return "exhausted";
  if (d.perCustomerLimit !== null && (ctx.customerRedemptions?.[d.id] ?? 0) >= d.perCustomerLimit) return "limit_reached";
  return null;
}

function isEligible(d: Discount, line: PricedLine): boolean {
  if (!d.eligibleProductIds && !d.eligibleCategoryIds) return true;
  if (d.eligibleProductIds?.includes(line.productId)) return true;
  return !!d.eligibleCategoryIds && (line.categoryIds ?? []).some((c) => d.eligibleCategoryIds?.includes(c));
}

export function evaluateDiscounts(input: readonly PricedLine[], discounts: readonly Discount[], ctx: DiscountContext): DiscountResult {
  // Canonical order (by variant id) decides allocation ties, as in SQL.
  const lines = [...input].sort((a, b) => (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0));
  const unit = lines.map((l) => l.unitPriceCents);
  const qty = lines.map((l) => l.qty);
  const full = lines.map((l) => l.unitPriceCents * l.qty);
  const subtotal = full.reduce((a, b) => a + b, 0);
  const code = normaliseCode(ctx.code);

  const ordered = discounts
    .filter((d) => (d.code === null && d.isActive) || (code !== null && d.code === code))
    .sort((a, b) => Number(a.code === null) - Number(b.code === null) || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));

  let codeStatus: DiscountCodeStatus | null = code !== null && !ordered.some((d) => d.code === code) ? "invalid" : null;
  const candidates: { d: Discount; eligible: boolean[]; amount: Cents }[] = [];
  for (const d of ordered) {
    let reason = rejection(d, subtotal, ctx);
    const eligible = lines.map((l) => isEligible(d, l));
    if (!reason && !eligible.some(Boolean)) reason = "not_eligible";
    if (d.code !== null) codeStatus = reason ?? "applied";
    if (reason) continue;
    const amounts = discountLineAmounts(d.type, d.value, d.config, eligible, unit, qty, full);
    candidates.push({ d, eligible, amount: amounts.reduce((a, b) => a + b, 0) });
  }

  let winner: (typeof candidates)[number] | null = null;
  for (const c of candidates) {
    if (c.d.type === "free_shipping" || c.d.stackable || c.amount <= 0) continue;
    if (!winner || c.amount > winner.amount) winner = c;
  }
  const toApply = [
    ...(winner ? [winner] : []),
    ...candidates.filter((c) => c !== winner && (c.d.type === "free_shipping" || (c.d.stackable && c.amount > 0))),
  ];

  const remaining = [...full];
  const lineDisc = full.map(() => 0);
  const applied: AppliedDiscount[] = [];
  let freeShipping = false;
  // Free shipping first in output order mirrors SQL's ordering by candidate position.
  for (const c of toApply) {
    if (c.d.type === "free_shipping") {
      freeShipping = true;
      applied.push({ id: c.d.id, code: c.d.code, title: c.d.title, type: c.d.type, amountCents: 0 });
      continue;
    }
    const amounts = discountLineAmounts(c.d.type, c.d.value, c.d.config, c.eligible, unit, qty, remaining);
    let sum = 0;
    amounts.forEach((a, i) => {
      remaining[i] = (remaining[i] ?? 0) - a;
      lineDisc[i] = (lineDisc[i] ?? 0) + a;
      sum += a;
    });
    if (sum > 0) applied.push({ id: c.d.id, code: c.d.code, title: c.d.title, type: c.d.type, amountCents: sum });
  }

  if (codeStatus === "applied" && !applied.some((a) => a.code === code)) codeStatus = "not_combinable";

  return {
    applied,
    freeShipping,
    discountCents: lineDisc.reduce((a, b) => a + b, 0),
    lineDiscounts: Object.fromEntries(lines.map((l, i) => [l.variantId, lineDisc[i] ?? 0])),
    code,
    codeStatus,
  };
}

export type TaxMode = "exclusive" | "inclusive";

/** Tax on an amount: added on top (exclusive) or the share already included (inclusive). Half-up rounding. */
export function computeTax(taxable: Cents, mode: TaxMode, rateBps: number): Cents {
  if (mode === "inclusive") return taxable - Math.floor((taxable * 10_000 + Math.floor((10_000 + rateBps) / 2)) / (10_000 + rateBps));
  return applyBps(taxable, rateBps);
}

export interface Totals {
  subtotalCents: Cents;
  discountCents: Cents;
  shippingFeeCents: Cents;
  shippingDiscountCents: Cents;
  shippingCents: Cents;
  taxCents: Cents;
  totalCents: Cents;
}

export function computeTotals(input: {
  subtotalCents: Cents;
  discountCents: Cents;
  shippingFeeCents: Cents;
  freeShipping: boolean;
  taxMode: TaxMode;
  taxRateBps: number;
}): Totals {
  const shippingDiscount = input.freeShipping ? input.shippingFeeCents : 0;
  const shipping = input.shippingFeeCents - shippingDiscount;
  const taxable = input.subtotalCents - input.discountCents + shipping;
  const tax = computeTax(taxable, input.taxMode, input.taxRateBps);
  return {
    subtotalCents: input.subtotalCents,
    discountCents: input.discountCents,
    shippingFeeCents: input.shippingFeeCents,
    shippingDiscountCents: shippingDiscount,
    shippingCents: shipping,
    taxCents: tax,
    totalCents: input.taxMode === "inclusive" ? taxable : taxable + tax,
  };
}

/** Cart weight and subtotal of the lines that can be bought. */
export function cartMeasures(lines: readonly { unitPriceCents: Cents; qty: number; weightG: number }[]) {
  return {
    subtotalCents: lines.reduce((a, l) => a + l.unitPriceCents * l.qty, 0),
    weightG: lines.reduce((a, l) => a + l.weightG * l.qty, 0),
    itemCount: lines.reduce((a, l) => a + l.qty, 0),
  };
}
