import { describe, expect, it } from "vitest";
import {
  addDays,
  defaultDeliveryMethod,
  deliveryFee,
  normalisePostalCode,
  resolveDeliveryMethods,
  zoneSpecificity,
  type DeliveryMethod,
  type DeliveryZone,
  type MethodZone,
  type ResolveDeliveryInput,
} from "./delivery";

// Mirrors supabase/seed.sql and the pgTAP checkout suite.
const m = (code: string, type: DeliveryMethod["type"], fee: number, sort: number, extra: Partial<DeliveryMethod> = {}): DeliveryMethod => ({
  id: code, code, name: code, type, baseFeeCents: fee, freeOverCents: null, etaMinDays: 1, etaMaxDays: 3,
  isActive: true, sortOrder: sort, config: {}, ...extra,
});
const METHODS: DeliveryMethod[] = [
  m("standard", "standard", 599, 10, { freeOverCents: 7500, config: { maxWeightG: 30000 } }),
  m("express", "express", 1499, 20, { config: { maxWeightG: 20000 } }),
  m("same_day", "same_day", 1999, 30, { etaMinDays: 0, config: { cutoffTime: "14:00", maxWeightG: 15000 } }),
  m("scheduled", "scheduled", 999, 40),
  m("pickup", "pickup", 0, 50),
  m("local_courier", "local_courier", 899, 60, { freeOverCents: 5000 }),
  m("freight", "freight", 4999, 70),
];
const BAY: DeliveryZone = { id: "bay", countries: ["US"], regions: ["CA"], postalPatterns: ["^94[0-9]{3}$", "^95[0-1][0-9]{2}$"], isActive: true };
const US: DeliveryZone = { id: "us", countries: ["US"], regions: [], postalPatterns: [], isActive: true };
const ZONES: DeliveryZone[] = [
  BAY,
  US,
  { id: "eu", countries: ["DE", "FR"], regions: [], postalPatterns: [], isActive: true },
];
const mz = (methodId: string, zoneId: string, fee: number | null = null, isAvailable = true): MethodZone => ({ methodId, zoneId, feeOverrideCents: fee, isAvailable });
const METHOD_ZONES: MethodZone[] = [
  ...["standard", "express", "freight"].flatMap((c) => [mz(c, "bay"), mz(c, "us")]),
  mz("standard", "eu", 1999), mz("express", "eu", 3999), mz("freight", "eu"),
  ...["same_day", "scheduled", "pickup", "local_courier"].map((c) => mz(c, "bay")),
];
const TODAY = "2026-12-16";
const SF = { country: "US", region: "CA", postalCode: "94103" };

function input(over: Partial<ResolveDeliveryInput> = {}): ResolveDeliveryInput {
  return {
    methods: METHODS, zones: ZONES, methodZones: METHOD_ZONES,
    slots: [
      { id: "sd1", methodId: "same_day", date: TODAY, startTime: "15:00", endTime: "18:00", capacity: 20, booked: 0 },
      { id: "sc1", methodId: "scheduled", date: addDays(TODAY, 1), startTime: "09:00", endTime: "12:00", capacity: 20, booked: 0 },
      { id: "sc0", methodId: "scheduled", date: TODAY, startTime: "15:00", endTime: "18:00", capacity: 20, booked: 0 },
    ],
    pickupLocations: [{ id: "store", methodId: "pickup", name: "Downtown store", isActive: true }],
    account: null, group: null, address: SF,
    cart: { weightG: 1000, productIds: ["lamp"], subtotalCents: 2000 },
    now: { date: TODAY, time: "10:00" },
    ...over,
  };
}
const codes = (i: ResolveDeliveryInput) => resolveDeliveryMethods(i).map((x) => x.code).sort();
const fee = (i: ResolveDeliveryInput, code: string) => resolveDeliveryMethods(i).find((x) => x.code === code)?.feeCents;

describe("zones", () => {
  it("scores specificity and rejects non-matches", () => {
    expect(zoneSpecificity(BAY, SF)).toBe(3);
    expect(zoneSpecificity(US, SF)).toBe(1);
    expect(zoneSpecificity(BAY, { country: "US", region: "CA", postalCode: "90001" })).toBe(0);
    expect(zoneSpecificity({ ...US, regions: ["NY"] }, SF)).toBe(0);
    expect(zoneSpecificity({ ...US, regions: ["ca"] }, SF)).toBe(2);
    expect(zoneSpecificity({ ...US, isActive: false }, SF)).toBe(0);
    expect(normalisePostalCode(" sw1a 1aa ")).toBe("SW1A1AA");
    expect(normalisePostalCode(null)).toBe("");
  });
});

describe("resolveDeliveryMethods", () => {
  it("offers local methods in the Bay Area, sorted by sort order", () => {
    expect(resolveDeliveryMethods(input()).map((x) => x.code)).toEqual(
      ["standard", "express", "same_day", "scheduled", "pickup", "local_courier", "freight"]);
    expect(fee(input(), "standard")).toBe(599);
    expect(fee(input(), "local_courier")).toBe(899);
  });

  it("uses wider zones and their fee overrides elsewhere", () => {
    expect(codes(input({ address: { country: "US", region: "CA", postalCode: "90001" } }))).toEqual(["express", "freight", "standard"]);
    expect(fee(input({ address: { country: "FR", postalCode: "75001" } }), "standard")).toBe(1999);
    expect(codes(input({ address: { country: "JP", postalCode: "100-0001" } }))).toEqual([]);
    expect(codes(input({ address: { country: " " } }))).toEqual([]);
  });

  it("applies cart rules", () => {
    expect(codes(input({ cart: { weightG: 25000, productIds: [], subtotalCents: 3000 } }))).not.toContain("express");
    expect(codes(input({ cart: { weightG: 50000, productIds: [], subtotalCents: 6000 } }))).toEqual(["freight", "pickup", "scheduled"].concat(["local_courier"]).sort());
    const methods = METHODS.map((x) => (x.code === "express" ? { ...x, config: { excludedProductIds: ["lamp"] } } : x));
    expect(codes(input({ methods }))).not.toContain("express");
  });

  it("frees shipping over the threshold", () => {
    expect(fee(input({ cart: { weightG: 1000, productIds: [], subtotalCents: 10000 } }), "standard")).toBe(0);
  });

  it("drops slot methods without bookable slots and respects the same-day cut-off", () => {
    const full = input().slots.map((s) => ({ ...s, booked: s.capacity }));
    expect(codes(input({ slots: full }))).not.toContain("scheduled");
    expect(codes(input({ now: { date: TODAY, time: "14:30" } }))).not.toContain("same_day");
    const sched = resolveDeliveryMethods(input()).find((x) => x.code === "scheduled");
    expect(sched?.slots.map((s) => s.id)).toEqual(["sc1"]); // today's slot is not schedulable
    expect(sched?.slots[0]?.remaining).toBe(20);
  });

  it("drops inactive methods, unavailable zones and pickup without locations", () => {
    expect(codes(input({ methods: METHODS.map((x) => (x.code === "local_courier" ? { ...x, isActive: false } : x)) }))).not.toContain("local_courier");
    const blocked = METHOD_ZONES.map((x) => (x.methodId === "standard" && x.zoneId === "bay" ? { ...x, isAvailable: false } : x));
    expect(codes(input({ methodZones: blocked }))).not.toContain("standard");
    expect(codes(input({ methodZones: blocked, address: { country: "US", region: "CA", postalCode: "90001" } }))).toContain("standard");
    expect(codes(input({ pickupLocations: [] }))).not.toContain("pickup");
  });

  it("picks the cheaper zone when two equally specific zones match", () => {
    const zones = [...ZONES, { id: "us2", countries: ["US"], regions: [], postalPatterns: [], isActive: true }];
    const methodZones = [mz("express", "us", 1200), mz("express", "us2", 1100)];
    expect(fee(input({ zones, methodZones, address: { country: "US", postalCode: "10001" } }), "express")).toBe(1100);
  });

  it("applies group and account levels", () => {
    const wholesale = { allowedMethodIds: ["freight", "pickup"], feeOverrideCents: null, freeShipping: false };
    expect(codes(input({ group: wholesale }))).toEqual(["freight", "pickup"]);
    const vip = { allowedMethodIds: null, feeOverrideCents: null, freeShipping: true };
    expect(Math.max(...resolveDeliveryMethods(input({ group: vip })).map((x) => x.feeCents))).toBe(0);
    const pickupOnly = { allowedMethodIds: ["pickup"], feeOverrideCents: null, freeShipping: false };
    expect(codes(input({ group: wholesale, account: pickupOnly }))).toEqual(["pickup"]);
    expect(fee(input({ account: { allowedMethodIds: null, feeOverrideCents: 123, freeShipping: false } }), "express")).toBe(123);
  });
});

describe("deliveryFee and defaults", () => {
  it("follows the precedence account → group → zone → base", () => {
    const method = m("express", "express", 1499, 20);
    expect(deliveryFee(method, 900, null, null, 0)).toBe(900);
    expect(deliveryFee(method, null, null, null, 0)).toBe(1499);
    expect(deliveryFee(method, 900, null, { allowedMethodIds: null, feeOverrideCents: 500, freeShipping: false }, 0)).toBe(500);
  });

  it("prefers the shopper, then account, then group default, when available", () => {
    const available = [{ id: "a" }, { id: "b" }];
    expect(defaultDeliveryMethod(available, { preferred: "b", account: "a" })).toBe("b");
    expect(defaultDeliveryMethod(available, { preferred: "x", account: "a" })).toBe("a");
    expect(defaultDeliveryMethod(available, { group: "b" })).toBe("b");
    expect(defaultDeliveryMethod(available, { preferred: null })).toBeNull();
  });
});
