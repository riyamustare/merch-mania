import { describe, expect, it } from "vitest";
import {
  cartMeasures,
  computeTax,
  computeTotals,
  discountLineAmounts,
  evaluateDiscounts,
  groupPrice,
  normaliseCode,
  type Discount,
  type PricedLine,
} from "./pricing";

// Same scenarios as supabase/tests/database/05_checkout.test.sql.
const NOW = new Date("2026-12-16T12:00:00Z");
const d = (over: Partial<Discount>): Discount => ({
  id: "d", code: null, title: "t", type: "percent", value: 0, config: {}, minSubtotalCents: 0,
  startsAt: null, endsAt: null, usageLimit: null, usageCount: 0, perCustomerLimit: null,
  eligibleGroupIds: null, eligibleProductIds: null, eligibleCategoryIds: null,
  stackable: false, isActive: true, createdAt: new Date("2026-01-01T00:00:00Z"), ...over,
});
const WELCOME10 = d({ id: "w10", code: "WELCOME10", value: 1000, perCustomerLimit: 1 });
const SAVE5 = d({ id: "s5", code: "SAVE5", type: "fixed", value: 500, minSubtotalCents: 5000, usageLimit: 10 });
const FREESHIP = d({ id: "fs", code: "FREESHIP", type: "free_shipping", minSubtotalCents: 2500 });
const VIP_BXGY = d({ id: "bx", type: "bxgy", config: { buyQty: 2, getQty: 1, getPercentBps: 10000 }, eligibleGroupIds: ["vip"] });
const ALL = [WELCOME10, SAVE5, FREESHIP, VIP_BXGY];

const lamp = (qty: number, price = 1000): PricedLine => ({ variantId: "v1", productId: "lamp", unitPriceCents: price, qty });
const chair = (qty: number): PricedLine => ({ variantId: "v3", productId: "chair", categoryIds: ["chairs"], unitPriceCents: 5000, qty });
const ctx = (over: Partial<Parameters<typeof evaluateDiscounts>[2]> = {}) => ({ now: NOW, groupId: null, code: null, ...over });

describe("codes", () => {
  it("normalises entered codes", () => {
    expect(normaliseCode(" welcome10 ")).toBe("WELCOME10");
    expect(normaliseCode("  ")).toBeNull();
    expect(normaliseCode(undefined)).toBeNull();
  });

  it("reports why a code doesn't apply", () => {
    expect(evaluateDiscounts([lamp(2)], ALL, ctx({ code: "NOPE" })).codeStatus).toBe("invalid");
    expect(evaluateDiscounts([lamp(2)], ALL, ctx({ code: "save5" })).codeStatus).toBe("min_subtotal");
    expect(evaluateDiscounts([chair(1)], [{ ...SAVE5, usageCount: 10 }], ctx({ code: "SAVE5" })).codeStatus).toBe("exhausted");
    expect(evaluateDiscounts([lamp(2)], ALL, ctx({ code: "WELCOME10", customerRedemptions: { w10: 1 } })).codeStatus).toBe("limit_reached");
    expect(evaluateDiscounts([lamp(3)], [{ ...FREESHIP, endsAt: NOW }], ctx({ code: "FREESHIP" })).codeStatus).toBe("expired");
    expect(evaluateDiscounts([lamp(3)], [{ ...FREESHIP, startsAt: new Date("2027-01-01") }], ctx({ code: "FREESHIP" })).codeStatus).toBe("invalid");
    expect(evaluateDiscounts([lamp(3)], [{ ...FREESHIP, isActive: false }], ctx({ code: "FREESHIP" })).codeStatus).toBe("invalid");
    expect(evaluateDiscounts([lamp(3)], [{ ...WELCOME10, eligibleProductIds: ["chair"] }], ctx({ code: "WELCOME10" })).codeStatus).toBe("not_eligible");
    expect(evaluateDiscounts([lamp(3)], [{ ...WELCOME10, eligibleGroupIds: ["vip"] }], ctx({ code: "WELCOME10" })).codeStatus).toBe("not_eligible");
    expect(evaluateDiscounts([lamp(3)], ALL, ctx()).codeStatus).toBeNull();
  });
});

describe("evaluateDiscounts", () => {
  it("applies percent and fixed codes", () => {
    expect(evaluateDiscounts([lamp(2)], ALL, ctx({ code: " welcome10 " })).discountCents).toBe(200);
    const r = evaluateDiscounts([chair(2)], ALL, ctx({ code: "SAVE5" }));
    expect(r.discountCents).toBe(500);
    expect(r.applied).toEqual([{ id: "s5", code: "SAVE5", title: "t", type: "fixed", amountCents: 500 }]);
  });

  it("flags free shipping without touching item amounts", () => {
    const r = evaluateDiscounts([lamp(3)], ALL, ctx({ code: "FREESHIP" }));
    expect(r.freeShipping).toBe(true);
    expect(r.discountCents).toBe(0);
    expect(r.codeStatus).toBe("applied");
  });

  it("lets the larger non-stackable discount win", () => {
    const chairs20 = d({ id: "c20", value: 2000, eligibleProductIds: ["chair"], createdAt: new Date("2026-06-01") });
    const r = evaluateDiscounts([lamp(2), chair(1)], [WELCOME10, chairs20], ctx({ code: "WELCOME10" }));
    expect(r.discountCents).toBe(1000);
    expect(r.codeStatus).toBe("not_combinable");
  });

  it("applies stackable discounts to what is left", () => {
    const chairs20 = d({ id: "c20", value: 2000, eligibleCategoryIds: ["chairs"], stackable: true });
    const r = evaluateDiscounts([chair(1), lamp(2)], [WELCOME10, chairs20], ctx({ code: "WELCOME10" }));
    expect(r.discountCents).toBe(1600);
    expect(r.lineDiscounts).toEqual({ v1: 200, v3: 1400 });
    expect(r.codeStatus).toBe("applied");
  });

  it("gives VIPs every third unit free (buy 2 get 1), using the group price", () => {
    const vipLamp = lamp(3, groupPrice(1000, 5));
    expect(vipLamp.unitPriceCents).toBe(950);
    expect(evaluateDiscounts([vipLamp], ALL, ctx({ groupId: "vip" })).discountCents).toBe(950);
    expect(evaluateDiscounts([lamp(2)], ALL, ctx({ groupId: "vip" })).discountCents).toBe(0);
    expect(evaluateDiscounts([lamp(3)], ALL, ctx()).discountCents).toBe(0);
  });

  it("never discounts more than the subtotal", () => {
    const big = d({ id: "big", type: "fixed", value: 999999, stackable: true });
    const r = evaluateDiscounts([lamp(1)], [big, { ...big, id: "big2" }], ctx());
    expect(r.discountCents).toBe(1000);
  });
});

describe("discountLineAmounts", () => {
  it("allocates exactly and respects eligibility", () => {
    expect(discountLineAmounts("percent", 1000, {}, [true, true, true], [333, 333, 334], [1, 1, 1], [333, 333, 334])).toEqual([33, 33, 34]);
    expect(discountLineAmounts("fixed", 100, {}, [true, false], [500, 500], [1, 1], [500, 500])).toEqual([100, 0]);
    expect(discountLineAmounts("percent", 20000, {}, [true], [100], [1], [100])).toEqual([100]);
    expect(discountLineAmounts("free_shipping", 0, {}, [true], [100], [1], [100])).toEqual([0]);
  });

  it("discounts the cheapest units of each full group", () => {
    // 5 units: 3000, 2000, 1000, 1000, 1000 → one group of 3: the 1000 unit at position 2.
    const out = discountLineAmounts("bxgy", 0, { buyQty: 2, getQty: 1, getPercentBps: 5000 }, [true, true, true], [3000, 2000, 1000], [1, 1, 3], [3000, 2000, 3000]);
    expect(out).toEqual([0, 0, 500]);
    expect(discountLineAmounts("bxgy", 0, {}, [true], [100], [2], [100])).toEqual([100]); // defaults buy 1 get 1, capped at base
  });
});

describe("tax and totals", () => {
  it("computes exclusive and inclusive tax with half-up rounding", () => {
    expect(computeTax(2599, "exclusive", 1000)).toBe(260);
    expect(computeTax(2599, "inclusive", 1000)).toBe(236);
    expect(computeTax(1000, "exclusive", 0)).toBe(0);
  });

  it("totals goods, shipping and tax", () => {
    expect(computeTotals({ subtotalCents: 2000, discountCents: 0, shippingFeeCents: 599, freeShipping: false, taxMode: "exclusive", taxRateBps: 1000 }))
      .toEqual({ subtotalCents: 2000, discountCents: 0, shippingFeeCents: 599, shippingDiscountCents: 0, shippingCents: 599, taxCents: 260, totalCents: 2859 });
    expect(computeTotals({ subtotalCents: 2000, discountCents: 0, shippingFeeCents: 599, freeShipping: false, taxMode: "inclusive", taxRateBps: 1000 }).totalCents).toBe(2599);
    const free = computeTotals({ subtotalCents: 3000, discountCents: 0, shippingFeeCents: 599, freeShipping: true, taxMode: "exclusive", taxRateBps: 0 });
    expect(free.shippingCents).toBe(0);
    expect(free.shippingDiscountCents).toBe(599);
    expect(free.totalCents).toBe(3000);
  });

  it("measures carts", () => {
    expect(cartMeasures([{ unitPriceCents: 1000, qty: 2, weightG: 500 }, { unitPriceCents: 3000, qty: 1, weightG: 25000 }]))
      .toEqual({ subtotalCents: 5000, weightG: 26000, itemCount: 3 });
  });
});
