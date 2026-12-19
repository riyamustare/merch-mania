import { z } from "zod";
import { cents, countryCode, email, uuid } from "./primitives";

/**
 * Inputs for the cart and checkout route handlers. The database re-validates
 * everything (prices, stock, delivery rules); these only reject malformed
 * requests early and turn camelCase into the RPC's snake_case.
 */

export const cartToken = uuid;

export const cartUpdateInput = z.object({
  variantId: uuid,
  qty: z.number().int().min(0).max(999),
  mode: z.enum(["add", "set"]).default("add"),
});
export type CartUpdateInput = z.infer<typeof cartUpdateInput>;

const e164 = z.string().trim().regex(/^\+[1-9][0-9]{6,14}$/, "Use international format, e.g. +14155550100");
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

/** A one-off shipping address typed at checkout (guests, or not saved). */
export const checkoutAddress = z.object({
  fullName: z.string().trim().min(1, "Enter a name").max(200),
  phone: e164.optional().or(z.literal("").transform(() => undefined)),
  line1: z.string().trim().min(1, "Enter an address").max(200),
  line2: optionalText(200),
  city: z.string().trim().min(1, "Enter a city").max(100),
  region: optionalText(100),
  postalCode: optionalText(20),
  country: z.string().trim().toUpperCase().pipe(countryCode),
});
export type CheckoutAddress = z.infer<typeof checkoutAddress>;

/** Partial address used only to estimate delivery options before the form is complete. */
export const addressDraft = z.object({
  country: z.string().trim().toUpperCase().pipe(countryCode),
  region: optionalText(100),
  postalCode: optionalText(20),
});

export const checkoutContact = z
  .object({
    email: email.optional(),
    phone: e164.optional(),
  })
  .refine((c) => c.email !== undefined || c.phone !== undefined, { error: "Enter an email or a phone number" });
export type CheckoutContact = z.infer<typeof checkoutContact>;

const discountCode = z
  .string()
  .trim()
  .max(64)
  .transform((v) => (v ? v.toUpperCase() : undefined))
  .optional();

const selection = {
  addressId: uuid.optional(),
  address: z.union([checkoutAddress, addressDraft]).optional(),
  deliveryMethodId: uuid.optional(),
  deliverySlotId: uuid.optional(),
  pickupLocationId: uuid.optional(),
  discountCode,
};

export const checkoutQuoteInput = z.object({
  ...selection,
  contact: z.object({ email: email.optional(), phone: e164.optional() }).optional(),
});
export type CheckoutQuoteInput = z.infer<typeof checkoutQuoteInput>;

/** Stripe and Razorpay are online gateways; the store setting decides which one checkout offers. */
export const paymentProvider = z.enum(["stripe", "razorpay", "cod"]);
export type PaymentProvider = z.infer<typeof paymentProvider>;

export const placeOrderInput = z
  .object({
    ...selection,
    address: checkoutAddress.optional(),
    idempotencyKey: uuid,
    paymentProvider,
    deliveryMethodId: uuid,
    expectedTotalCents: cents,
    contact: checkoutContact.optional(),
    customerNote: optionalText(1000),
  })
  .refine((o) => o.addressId !== undefined || o.address !== undefined, {
    error: "Enter a delivery address",
    path: ["address"],
  });
export type PlaceOrderInput = z.infer<typeof placeOrderInput>;

/** Address in the shape the SQL functions read (snake_case, no empty keys). */
export function toAddressJson(a: Partial<CheckoutAddress> | undefined): Record<string, string> | null {
  if (!a) return null;
  const out: Record<string, string> = {};
  const map: [keyof CheckoutAddress, string][] = [
    ["fullName", "full_name"], ["phone", "phone"], ["line1", "line1"], ["line2", "line2"],
    ["city", "city"], ["region", "region"], ["postalCode", "postal_code"], ["country", "country"],
  ];
  for (const [from, to] of map) {
    const v = a[from];
    if (v) out[to] = v;
  }
  return out;
}

/** Arguments for `public.checkout_quote`. */
export function quoteRpcArgs(i: CheckoutQuoteInput, cartTokenValue: string | null) {
  return {
    p_cart_token: cartTokenValue ?? undefined,
    p_address: toAddressJson(i.address) ?? undefined,
    p_address_id: i.addressId,
    p_delivery_method_id: i.deliveryMethodId,
    p_delivery_slot_id: i.deliverySlotId,
    p_pickup_location_id: i.pickupLocationId,
    p_discount_code: i.discountCode,
    p_contact: i.contact,
  };
}

/** Arguments for `public.place_order`. */
export function placeOrderRpcArgs(i: PlaceOrderInput, cartTokenValue: string | null) {
  return {
    p_idempotency_key: i.idempotencyKey,
    p_payment_provider: i.paymentProvider,
    p_delivery_method_id: i.deliveryMethodId,
    p_expected_total_cents: i.expectedTotalCents,
    p_cart_token: cartTokenValue ?? undefined,
    p_address: toAddressJson(i.address) ?? undefined,
    p_address_id: i.addressId,
    p_delivery_slot_id: i.deliverySlotId,
    p_pickup_location_id: i.pickupLocationId,
    p_discount_code: i.discountCode,
    p_contact: i.contact,
    p_customer_note: i.customerNote,
  };
}
