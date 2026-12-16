import { describe, expect, it } from "vitest";
import {
  cartUpdateInput,
  checkoutContact,
  checkoutQuoteInput,
  placeOrderInput,
  placeOrderRpcArgs,
  quoteRpcArgs,
  toAddressJson,
} from "./checkout";

const V = "00000000-0000-4000-8000-000000000001";
const K = "00000000-0000-4000-8000-0000000000aa";
const ADDRESS = { fullName: " Ada ", line1: "1 Market St", line2: "", city: "San Francisco", region: "CA", postalCode: "94103", country: "us" };

describe("cartUpdateInput", () => {
  it("defaults to add and bounds the quantity", () => {
    expect(cartUpdateInput.parse({ variantId: V, qty: 2 })).toEqual({ variantId: V, qty: 2, mode: "add" });
    expect(cartUpdateInput.safeParse({ variantId: V, qty: 1000 }).success).toBe(false);
    expect(cartUpdateInput.safeParse({ variantId: V, qty: 1.5 }).success).toBe(false);
    expect(cartUpdateInput.safeParse({ variantId: "x", qty: 1 }).success).toBe(false);
  });
});

describe("contact", () => {
  it("needs an email or a phone", () => {
    expect(checkoutContact.safeParse({}).success).toBe(false);
    expect(checkoutContact.parse({ email: " A@Example.com " })).toEqual({ email: "a@example.com" });
    expect(checkoutContact.safeParse({ phone: "4155550100" }).success).toBe(false);
  });
});

describe("checkout inputs", () => {
  it("normalises addresses and codes", () => {
    const q = checkoutQuoteInput.parse({ address: ADDRESS, discountCode: " save5 " });
    expect(q.discountCode).toBe("SAVE5");
    expect(toAddressJson(q.address)).toEqual({ full_name: "Ada", line1: "1 Market St", city: "San Francisco", region: "CA", postal_code: "94103", country: "US" });
    expect(checkoutQuoteInput.parse({ discountCode: "  " }).discountCode).toBeUndefined();
    expect(checkoutQuoteInput.parse({ address: { country: "fr" } }).address).toEqual({ country: "FR" });
    expect(toAddressJson(undefined)).toBeNull();
  });

  it("requires an address, a method, a key and a total to place an order", () => {
    const ok = placeOrderInput.safeParse({ idempotencyKey: K, paymentProvider: "cod", deliveryMethodId: V, expectedTotalCents: 2859, address: ADDRESS, contact: { email: "a@b.co" } });
    expect(ok.success).toBe(true);
    expect(placeOrderInput.safeParse({ idempotencyKey: K, paymentProvider: "cod", deliveryMethodId: V, expectedTotalCents: 1 }).success).toBe(false);
    expect(placeOrderInput.safeParse({ idempotencyKey: K, paymentProvider: "paypal", deliveryMethodId: V, expectedTotalCents: 1, addressId: V }).success).toBe(false);
    expect(placeOrderInput.safeParse({ idempotencyKey: K, paymentProvider: "cod", deliveryMethodId: V, expectedTotalCents: -1, addressId: V }).success).toBe(false);
  });

  it("maps to RPC arguments", () => {
    const o = placeOrderInput.parse({ idempotencyKey: K, paymentProvider: "stripe", deliveryMethodId: V, expectedTotalCents: 100, addressId: V, customerNote: " leave at door " });
    expect(placeOrderRpcArgs(o, "tok")).toMatchObject({ p_idempotency_key: K, p_payment_provider: "stripe", p_address_id: V, p_address: undefined, p_cart_token: "tok", p_customer_note: "leave at door" });
    expect(quoteRpcArgs({}, null)).toMatchObject({ p_cart_token: undefined, p_address: undefined });
  });
});
