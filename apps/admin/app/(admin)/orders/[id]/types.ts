export interface OrderItem {
  id: string;
  sku: string;
  title: string;
  variant_title: string;
  variant_id: string | null;
  unit_price_cents: number;
  qty: number;
  discount_cents: number;
  refunded_qty: number;
}

export interface OrderEvent {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  is_public: boolean;
  actor_email: string | null;
  created_at: string;
}

export interface Refund {
  id: string;
  amount_cents: number;
  reason: string;
  status: "pending" | "succeeded" | "failed";
  restock: boolean;
  items: { sku: string; qty: number }[];
  created_at: string;
  created_by_email: string | null;
  provider_ref: string | null;
}

export interface Address {
  full_name?: string;
  phone?: string;
  line1?: string;
  line2?: string;
  city?: string;
  region?: string;
  postal_code?: string;
  country?: string;
  pickup_location?: string;
}

export interface OrderDetail {
  order: {
    id: string;
    order_number: number;
    display_number: string;
    profile_id: string | null;
    contact_email: string | null;
    contact_phone: string | null;
    status: string;
    payment_status: string;
    fulfillment_status: string;
    payment_provider: string;
    delivery_method_id: string | null;
    delivery_method_snapshot: { name?: string; type?: string; fee_cents?: number; slot?: { date: string; start_time: string; end_time: string } | null; pickup_location?: { name: string } | null };
    shipping_address: Address | null;
    billing_address: Address | null;
    subtotal_cents: number;
    discount_cents: number;
    shipping_cents: number;
    tax_cents: number;
    total_cents: number;
    refunded_cents: number;
    currency: string;
    discount_codes: string[];
    customer_note: string | null;
    placed_at: string;
    cancelled_at: string | null;
  };
  pay_token: string | null;
  items: OrderItem[];
  events: OrderEvent[];
  payments: { id: string; provider: string; provider_ref: string | null; amount_cents: number; status: string; created_at: string }[];
  refunds: Refund[];
  reservations: { variant_id: string; location: string; qty: number; expires_at: string }[];
  customer: { id: string; full_name: string | null; email: string | null; phone: string | null; status: string; orders_count: number; lifetime_value_cents: number } | null;
}

export function addressLines(a: Address | null | undefined): string[] {
  if (!a) return [];
  return [
    a.pickup_location ? `Pickup: ${a.pickup_location}` : null,
    a.full_name,
    a.line1,
    a.line2,
    [a.postal_code, a.city, a.region].filter(Boolean).join(" "),
    a.country,
    a.phone,
  ].filter((l): l is string => Boolean(l));
}
