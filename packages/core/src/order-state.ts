/**
 * Order state machine. The database stores three independent dimensions
 * (status, payment_status, fulfillment_status); this module is the single
 * source of truth for which transitions are legal. Postgres functions that
 * change status enforce the same table (kept in sync by tests).
 */
export const ORDER_STATUSES = ["pending", "confirmed", "processing", "completed", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = ["pending", "authorized", "paid", "partially_refunded", "refunded", "failed", "voided"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const FULFILLMENT_STATUSES = [
  "unfulfilled", "packed", "shipped", "delivered", "ready_for_pickup", "picked_up", "returned", "cancelled",
] as const;
export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number];

const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["processing", "cancelled"],
  processing: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
};

const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  pending: ["authorized", "paid", "failed", "voided"],
  authorized: ["paid", "voided", "failed"],
  paid: ["partially_refunded", "refunded"],
  partially_refunded: ["partially_refunded", "refunded"],
  refunded: [],
  // The shopper retries (a new attempt, or the same PaymentIntent succeeding),
  // or the unpaid order expires.
  failed: ["pending", "paid", "voided"],
  voided: [],
};

const FULFILLMENT_TRANSITIONS: Record<FulfillmentStatus, readonly FulfillmentStatus[]> = {
  unfulfilled: ["packed", "cancelled"],
  packed: ["shipped", "ready_for_pickup", "unfulfilled", "cancelled"],
  shipped: ["delivered", "returned"],
  ready_for_pickup: ["picked_up", "cancelled"],
  delivered: ["returned"],
  picked_up: ["returned"],
  returned: [],
  cancelled: [],
};

/** The three transition tables, for display and for the SQL mirror check. */
export const TRANSITIONS = {
  status: ORDER_TRANSITIONS,
  payment_status: PAYMENT_TRANSITIONS,
  fulfillment_status: FULFILLMENT_TRANSITIONS,
} as const;

export function canTransitionOrder(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}
export function canTransitionPayment(from: PaymentStatus, to: PaymentStatus): boolean {
  return PAYMENT_TRANSITIONS[from].includes(to);
}
export function canTransitionFulfillment(from: FulfillmentStatus, to: FulfillmentStatus): boolean {
  return FULFILLMENT_TRANSITIONS[from].includes(to);
}

export interface OrderState {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  fulfillmentStatus: FulfillmentStatus;
}

/** Address / delivery method may only be edited before anything has shipped. */
export function isEditable(o: OrderState): boolean {
  return (o.status === "pending" || o.status === "confirmed" || o.status === "processing")
    && (o.fulfillmentStatus === "unfulfilled" || o.fulfillmentStatus === "packed");
}

/** Cancelling releases reserved stock; not allowed once goods have left. */
export function isCancellable(o: OrderState): boolean {
  return ORDER_TRANSITIONS[o.status].includes("cancelled")
    && (o.fulfillmentStatus === "unfulfilled" || o.fulfillmentStatus === "packed" || o.fulfillmentStatus === "ready_for_pickup");
}

export function isRefundable(o: OrderState): boolean {
  return o.paymentStatus === "paid" || o.paymentStatus === "partially_refunded";
}

export class InvalidTransitionError extends Error {
  constructor(kind: string, from: string, to: string) {
    super(`Invalid ${kind} transition: ${from} → ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export function transitionOrder(o: OrderState, to: OrderStatus): OrderState {
  if (!canTransitionOrder(o.status, to)) throw new InvalidTransitionError("order", o.status, to);
  if (to === "cancelled" && !isCancellable(o)) throw new InvalidTransitionError("order", o.status, to);
  return { ...o, status: to };
}
