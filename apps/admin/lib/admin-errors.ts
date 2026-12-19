/**
 * Human messages for the error codes admin database functions raise
 * (P0001 with the code as the message, JSON detail). Shared by server actions
 * and client components.
 */
const MESSAGES: Record<string, string> = {
  forbidden: "You don't have permission to do that.",
  not_found: "That record no longer exists.",
  invalid_request: "Some of the details are invalid.",
  too_many: "That's too many records for one go. Narrow the selection.",
  not_cancellable: "This order can't be cancelled any more (it has shipped or is already closed).",
  not_refundable: "This order has no captured payment left to refund.",
  invalid_amount: "The refund amount is more than what's left to refund.",
  invalid_items: "The item quantities are more than what's left to refund.",
  reason_required: "Give a reason.",
  not_editable: "This order can't be edited any more (fulfilment has started).",
  invalid_address: "The address is incomplete.",
  pickup_order: "This is a pickup order: change the delivery method instead of the address.",
  slot_unavailable: "Pick an available delivery slot.",
  slot_full: "That delivery slot is full.",
  pickup_location_required: "Pick a pickup location.",
  delivery_unavailable: "That delivery method isn't available for this order or customer.",
  payment_unavailable: "That payment method isn't available for this order or customer.",
  discount_unavailable: "That discount code can't be used.",
  price_changed: "Prices changed since the preview. Review the new total and try again.",
  out_of_stock: "Not enough stock for one of the items.",
  cart_empty: "Add at least one item.",
  contact_required: "Enter an email or phone number for the customer.",
  customer_blocked: "This customer is blocked.",
  customer_not_found: "Customer not found.",
  idempotency_conflict: "This request was already used for something else. Reload and try again.",
  staff_account: "Staff accounts are managed under Staff, not Customers.",
  negative_stock: "Stock can't go below zero.",
  below_reserved: "Stock can't go below what's reserved for open orders.",
  provider_error: "The payment provider didn't accept the refund. It's saved as pending: retry from the order.",
  gateway_not_configured: "This order's payment gateway has no API keys configured on the admin server.",
  refund_in_progress: "This refund is already being sent to the payment provider. Reload the order in a minute.",
  slug_taken: "That URL handle is already used. Pick another.",
  sku_taken: "That SKU is already used by another variant.",
  duplicate: "That already exists.",
  in_use: "It's still in use, so it can't be deleted. Archive it instead.",
  invalid_image: "The image upload didn't finish. Try again.",
};

export function adminErrorMessage(code: string | undefined | null): string {
  return (code && MESSAGES[code]) || "Something went wrong. Please try again.";
}

export type ActionResult<T = undefined> =
  | { ok: true; data: T; message?: string }
  | { ok: false; error: string; code?: string; fieldErrors?: Record<string, string[] | undefined> };
