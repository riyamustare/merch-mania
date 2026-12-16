/**
 * Delivery resolution (spec §6). Same rules as `private.delivery_options()` in
 * supabase/migrations/20261215001100_cart_checkout.sql, which is the authority
 * at checkout; this copy serves previews (admin "what will this customer see")
 * and is tested against the same scenarios as the pgTAP suite.
 *
 *   available = active methods
 *             ∩ methods serving the address's zone (most specific matching zone
 *               decides: postal pattern > region > country)
 *             ∩ (account.allowed ?? group.allowed ?? all)
 *             − slot methods (scheduled, same_day) without a bookable slot
 *             − methods failing cart rules (max weight, excluded products)
 *             − pickup methods without an active pickup location
 *   fee       = account override ?? group override ?? zone override ?? base fee
 *               → 0 if account/group free shipping, or subtotal ≥ free-over threshold
 */
import type { Cents } from "./money";

export const DELIVERY_TYPES = ["standard", "express", "same_day", "scheduled", "pickup", "local_courier", "freight", "custom"] as const;
export type DeliveryType = (typeof DELIVERY_TYPES)[number];

export interface DeliveryMethodConfig {
  maxWeightG?: number;
  excludedProductIds?: readonly string[];
  /** Same-day orders must be placed before this store-local time ("HH:MM"). */
  cutoffTime?: string;
}

export interface DeliveryMethod {
  id: string;
  code: string;
  name: string;
  type: DeliveryType;
  baseFeeCents: Cents;
  freeOverCents: Cents | null;
  etaMinDays: number;
  etaMaxDays: number;
  isActive: boolean;
  sortOrder: number;
  config: DeliveryMethodConfig;
}

export interface DeliveryZone {
  id: string;
  countries: readonly string[];
  regions: readonly string[];
  /** Regexes matched against the postal code, upper-cased without spaces. */
  postalPatterns: readonly string[];
  isActive: boolean;
}

export interface MethodZone {
  methodId: string;
  zoneId: string;
  feeOverrideCents: Cents | null;
  isAvailable: boolean;
}

export interface DeliverySlot {
  id: string;
  methodId: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM */
  startTime: string;
  endTime: string;
  capacity: number;
  booked: number;
}

export interface PickupLocation {
  id: string;
  methodId: string | null;
  name: string;
  isActive: boolean;
}

/** Group- or account-level overrides. null allowedMethodIds = inherit. */
export interface DeliveryOverrides {
  allowedMethodIds: readonly string[] | null;
  feeOverrideCents: Cents | null;
  freeShipping: boolean;
}

export interface DeliveryAddress {
  country: string;
  region?: string | null;
  postalCode?: string | null;
}

export interface ResolveDeliveryInput {
  methods: readonly DeliveryMethod[];
  zones: readonly DeliveryZone[];
  methodZones: readonly MethodZone[];
  slots: readonly DeliverySlot[];
  pickupLocations: readonly PickupLocation[];
  account: DeliveryOverrides | null;
  group: DeliveryOverrides | null;
  address: DeliveryAddress;
  /** subtotalCents: merchandise subtotal after discounts. */
  cart: { weightG: number; productIds: readonly string[]; subtotalCents: Cents };
  /** Store-local date (YYYY-MM-DD) and time (HH:MM). */
  now: { date: string; time: string };
}

export interface AvailableSlot {
  id: string;
  date: string;
  startTime: string;
  endTime: string;
  remaining: number;
}

export interface AvailableMethod {
  id: string;
  code: string;
  name: string;
  type: DeliveryType;
  etaMinDays: number;
  etaMaxDays: number;
  baseFeeCents: Cents;
  feeCents: Cents;
  requiresSlot: boolean;
  slots: AvailableSlot[];
  pickupLocations: { id: string; name: string }[];
}

const SLOT_TYPES: readonly DeliveryType[] = ["scheduled", "same_day"];
const SCHEDULE_HORIZON_DAYS = 30;

export function requiresSlot(type: DeliveryType): boolean {
  return SLOT_TYPES.includes(type);
}

export function normalisePostalCode(value: string | null | undefined): string {
  return (value ?? "").replace(/\s/g, "").toUpperCase();
}

/** 0 when the zone doesn't match; otherwise 3 postal, 2 region, 1 country. */
export function zoneSpecificity(zone: DeliveryZone, address: DeliveryAddress): number {
  const country = address.country.trim().toUpperCase();
  const region = (address.region ?? "").trim().toUpperCase();
  const postal = normalisePostalCode(address.postalCode);
  if (!zone.isActive || !zone.countries.map((c) => c.toUpperCase()).includes(country)) return 0;
  if (zone.regions.length > 0 && !zone.regions.map((r) => r.toUpperCase()).includes(region)) return 0;
  if (zone.postalPatterns.length > 0 && !zone.postalPatterns.some((p) => new RegExp(p).test(postal))) return 0;
  return zone.postalPatterns.length > 0 ? 3 : zone.regions.length > 0 ? 2 : 1;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The zone row that decides for a method: most specific, then available, then cheapest override. */
function decidingZone(methodId: string, input: ResolveDeliveryInput): MethodZone | null {
  let best: { mz: MethodZone; spec: number } | null = null;
  for (const mz of input.methodZones) {
    if (mz.methodId !== methodId) continue;
    const zone = input.zones.find((z) => z.id === mz.zoneId);
    const spec = zone ? zoneSpecificity(zone, input.address) : 0;
    if (spec === 0) continue;
    if (!best || isBetter(mz, spec, best.mz, best.spec, zone, input)) best = { mz, spec };
  }
  return best?.mz ?? null;
}

function isBetter(a: MethodZone, aSpec: number, b: MethodZone, bSpec: number, aZone: DeliveryZone | undefined, input: ResolveDeliveryInput): boolean {
  if (aSpec !== bSpec) return aSpec > bSpec;
  if (a.isAvailable !== b.isAvailable) return a.isAvailable;
  const af = a.feeOverrideCents ?? Number.POSITIVE_INFINITY;
  const bf = b.feeOverrideCents ?? Number.POSITIVE_INFINITY;
  if (af !== bf) return af < bf;
  const bZone = input.zones.find((z) => z.id === b.zoneId);
  return (aZone?.id ?? "") < (bZone?.id ?? "");
}

function bookableSlots(method: DeliveryMethod, input: ResolveDeliveryInput): AvailableSlot[] {
  const { date: today, time: now } = input.now;
  return input.slots
    .filter((s) => s.methodId === method.id && s.booked < s.capacity)
    .filter((s) => {
      if (method.type === "same_day") {
        return s.date === today && s.startTime > now && (method.config.cutoffTime === undefined || now < method.config.cutoffTime);
      }
      return s.date >= addDays(today, Math.max(method.etaMinDays, 1)) && s.date <= addDays(today, SCHEDULE_HORIZON_DAYS);
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))
    .map((s) => ({ id: s.id, date: s.date, startTime: s.startTime, endTime: s.endTime, remaining: s.capacity - s.booked }));
}

export function deliveryFee(
  method: DeliveryMethod,
  zoneFeeCents: Cents | null,
  account: DeliveryOverrides | null,
  group: DeliveryOverrides | null,
  subtotalCents: Cents,
): Cents {
  if (account?.freeShipping || group?.freeShipping) return 0;
  if (method.freeOverCents !== null && subtotalCents >= method.freeOverCents) return 0;
  return account?.feeOverrideCents ?? group?.feeOverrideCents ?? zoneFeeCents ?? method.baseFeeCents;
}

export function resolveDeliveryMethods(input: ResolveDeliveryInput): AvailableMethod[] {
  if (input.address.country.trim() === "") return [];
  const allowed = input.account?.allowedMethodIds ?? input.group?.allowedMethodIds ?? null;
  const result: (AvailableMethod & { sortOrder: number })[] = [];

  for (const m of input.methods) {
    if (!m.isActive) continue;
    if (allowed && !allowed.includes(m.id)) continue;
    const zone = decidingZone(m.id, input);
    if (!zone?.isAvailable) continue;
    if (m.config.maxWeightG !== undefined && input.cart.weightG > m.config.maxWeightG) continue;
    if (m.config.excludedProductIds?.some((id) => input.cart.productIds.includes(id))) continue;

    const slots = requiresSlot(m.type) ? bookableSlots(m, input) : [];
    if (requiresSlot(m.type) && slots.length === 0) continue;
    const pickupLocations =
      m.type === "pickup"
        ? input.pickupLocations
            .filter((p) => p.isActive && p.methodId === m.id)
            .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
            .map((p) => ({ id: p.id, name: p.name }))
        : [];
    if (m.type === "pickup" && pickupLocations.length === 0) continue;

    result.push({
      id: m.id,
      code: m.code,
      name: m.name,
      type: m.type,
      etaMinDays: m.etaMinDays,
      etaMaxDays: m.etaMaxDays,
      baseFeeCents: m.baseFeeCents,
      feeCents: deliveryFee(m, zone.feeOverrideCents, input.account, input.group, input.cart.subtotalCents),
      requiresSlot: requiresSlot(m.type),
      slots,
      pickupLocations,
      sortOrder: m.sortOrder,
    });
  }

  return result
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map(({ sortOrder: _sortOrder, ...rest }) => rest);
}

/** Shopper preference, then account default, then group default, if available. */
export function defaultDeliveryMethod(
  available: readonly { id: string }[],
  candidates: { preferred?: string | null; account?: string | null; group?: string | null },
): string | null {
  for (const id of [candidates.preferred, candidates.account, candidates.group]) {
    if (id && available.some((m) => m.id === id)) return id;
  }
  return null;
}
