/**
 * Shapes returned by the cart/checkout RPCs (jsonb in the database) and the
 * friendly text for their error codes. Client-safe: no server imports.
 */

/** Online gateways (Stripe or Razorpay, whichever the store has switched on) and cash on delivery. */
export type PaymentProviderName = "stripe" | "razorpay" | "cod";
export const isOnlinePayment = (p: string): p is "stripe" | "razorpay" => p === "stripe" || p === "razorpay";
export const PROVIDER_LABEL: Record<PaymentProviderName, string> = {
  stripe: "Card",
  razorpay: "Card, UPI or netbanking",
  cod: "Cash on delivery",
};

export interface CartImage {
  path: string;
  alt: string | null;
  width: number | null;
  height: number | null;
}

export interface CartLine {
  variant_id: string;
  product_id: string;
  sku: string;
  slug: string;
  title: string;
  variant_title: string;
  options: Record<string, string>;
  list_price_cents: number;
  unit_price_cents: number;
  compare_at_cents: number | null;
  qty: number;
  weight_g: number;
  purchasable: boolean;
  available: number;
  image: CartImage | null;
}

export interface CartView {
  token: string | null;
  merged: boolean;
  currency: string;
  items: CartLine[];
  item_count: number;
  subtotal_cents: number;
}

export interface DeliverySlotOption {
  id: string;
  date: string;
  start_time: string;
  end_time: string;
  remaining: number;
}

export interface PickupLocationOption {
  id: string;
  name: string;
  address: Record<string, string> | null;
  /** e.g. {"mon-fri": "09:00-18:00", "sat": "10:00-16:00"} */
  hours: Record<string, string> | null;
}

export function formatHours(hours: Record<string, string> | null): string {
  if (!hours) return "";
  return Object.entries(hours)
    .map(([days, time]) => `${days.replace(/^./, (c) => c.toUpperCase())} ${time}`)
    .join(", ");
}

export interface DeliveryOption {
  id: string;
  code: string;
  name: string;
  description: string | null;
  type: string;
  eta_min_days: number;
  eta_max_days: number;
  base_fee_cents: number;
  fee_cents: number;
  requires_slot: boolean;
  slots: DeliverySlotOption[];
  pickup_locations: PickupLocationOption[];
}

export interface QuoteProblem {
  code: "item_unavailable" | "out_of_stock";
  variant_id: string;
  title: string;
  requested?: number;
  available?: number;
}

export interface AppliedDiscount {
  id: string;
  code: string | null;
  title: string;
  type: string;
  amount_cents: number;
}

export type DiscountCodeStatus =
  | "invalid" | "expired" | "not_eligible" | "min_subtotal" | "exhausted" | "limit_reached" | "not_combinable" | "applied";

export interface Quote {
  token: string | null;
  merged: boolean;
  currency: string;
  items: (CartLine & { line_subtotal_cents: number; discount_cents: number })[];
  item_count: number;
  subtotal_cents: number;
  discount_cents: number;
  discounts: AppliedDiscount[];
  discount_code: string | null;
  discount_code_status: DiscountCodeStatus | null;
  free_shipping: boolean;
  address_complete: boolean;
  delivery_methods: DeliveryOption[];
  default_delivery_method_id: string | null;
  delivery_method_id: string | null;
  delivery_method: DeliveryOption | null;
  slot_ok: boolean;
  pickup_ok: boolean;
  shipping_fee_cents: number;
  shipping_discount_cents: number;
  shipping_cents: number;
  tax_mode: "inclusive" | "exclusive";
  tax_cents: number;
  total_cents: number;
  payment_providers: PaymentProviderName[];
  problems: QuoteProblem[];
}

export interface OrderResult {
  order_id: string;
  order_number: number;
  display_number: string;
  access_token: string;
  status: string;
  payment_status: string;
  payment_provider: PaymentProviderName;
  total_cents: number;
  currency: string;
  replayed: boolean;
}

/** What the pay page needs to open the gateway's payment form (POST /api/orders/[id]/payment). */
export interface PaymentStart {
  provider: "stripe" | "razorpay";
  /** Stripe: the PaymentIntent client secret. Razorpay: the Razorpay order id. */
  clientSecret: string;
  /** Stripe publishable key, or Razorpay key id. Empty when not configured. */
  publicKey: string;
  amountCents: number;
  currency: string;
  orderNumber: string;
  email: string | null;
  phone: string | null;
}

export interface OrderLookup extends OrderResult {
  placed_at: string;
  fulfillment_status: string;
  contact_email: string | null;
  contact_phone: string | null;
  shipping_address: Record<string, string> | null;
  delivery_method: {
    name: string;
    type: string;
    slot?: { date: string; start_time: string; end_time: string } | null;
    pickup_location?: { name: string } | null;
  } | null;
  subtotal_cents: number;
  discount_cents: number;
  shipping_cents: number;
  tax_cents: number;
  discount_codes: string[];
  items: { title: string; variant_title: string; sku: string; qty: number; unit_price_cents: number; discount_cents: number }[];
  events: { type: string; at: string; payload: Record<string, unknown> }[];
  payment: { provider: string; status: string; provider_ref: string | null } | null;
  payment_expires_at: string | null;
}

/** Error body every cart/checkout route returns on failure. */
export interface ApiError {
  error: string;
  message: string;
  detail?: Record<string, unknown> | null;
}

const MESSAGES: Record<string, string> = {
  invalid_request: "Something about that request wasn't right. Please refresh and try again.",
  invalid_quantity: "Choose a quantity between 1 and 999.",
  item_unavailable: "Sorry, that item is no longer available.",
  out_of_stock: "Sorry, there isn't enough stock for one of the items in your cart.",
  cart_full: "Your cart has reached its 100-item limit.",
  cart_empty: "Your cart is empty.",
  contact_required: "Enter an email address or phone number so we can reach you about your order.",
  invalid_address: "Please complete your delivery address.",
  delivery_unavailable: "The selected delivery method isn't available for this address and cart.",
  slot_unavailable: "Please choose a delivery time slot.",
  slot_full: "That delivery slot just filled up. Please choose another.",
  pickup_location_required: "Please choose a pickup location.",
  payment_unavailable: "That payment method isn't available for this order.",
  discount_unavailable: "The discount code can no longer be applied. Remove it to continue.",
  price_changed: "Prices or delivery costs changed since you last looked. Please review the new total.",
  customer_blocked: "We can't accept orders from this account. Please contact support.",
  idempotency_conflict: "This checkout was already used. Please refresh the page.",
  order_not_found: "We couldn't find that order.",
  payment_failed: "We couldn't start the payment. Please try again.",
  rate_limited: "You're going a little fast. Please wait a moment and try again.",
  forbidden: "This request was blocked. Please refresh the page and try again.",
  unavailable: "Something went wrong on our side. Please try again.",
};

export function errorMessage(code: string): string {
  return MESSAGES[code] ?? MESSAGES.unavailable ?? "Something went wrong.";
}

export const DISCOUNT_STATUS_TEXT: Record<DiscountCodeStatus, string> = {
  applied: "Code applied.",
  invalid: "That code isn't valid.",
  expired: "That code has expired.",
  not_eligible: "That code doesn't apply to the items in your cart.",
  min_subtotal: "Your order doesn't meet this code's minimum spend yet.",
  exhausted: "That code has been fully redeemed.",
  limit_reached: "You've already used this code.",
  not_combinable: "This code can't be combined with a better offer that's already applied.",
};

/** Throws ApiError-shaped errors for non-2xx JSON responses. */
export class CheckoutApiError extends Error {
  constructor(public readonly code: string, message: string, public readonly status: number, public readonly detail?: Record<string, unknown> | null) {
    super(message);
  }
}

export async function postJson<T>(url: string, body: unknown, init?: { signal?: AbortSignal }): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: init?.signal ?? null,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (data ?? {}) as Partial<ApiError>;
    const code = e.error ?? "unavailable";
    throw new CheckoutApiError(code, e.message ?? errorMessage(code), res.status, e.detail ?? null);
  }
  return data as T;
}
