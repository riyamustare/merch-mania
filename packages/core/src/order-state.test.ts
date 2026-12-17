import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  TRANSITIONS,
  canTransitionFulfillment,
  canTransitionOrder,
  canTransitionPayment,
  InvalidTransitionError,
  isCancellable,
  isEditable,
  isRefundable,
  transitionOrder,
  type OrderState,
} from "./order-state";

const fresh: OrderState = { status: "pending", paymentStatus: "pending", fulfillmentStatus: "unfulfilled" };

describe("order state machine", () => {
  it("allows the happy path", () => {
    let o = fresh;
    o = transitionOrder(o, "confirmed");
    o = transitionOrder(o, "processing");
    o = transitionOrder(o, "completed");
    expect(o.status).toBe("completed");
  });

  it("terminal states have no exits", () => {
    expect(canTransitionOrder("completed", "pending")).toBe(false);
    expect(canTransitionOrder("cancelled", "pending")).toBe(false);
  });

  it("rejects skipping states", () => {
    expect(() => transitionOrder(fresh, "completed")).toThrow(InvalidTransitionError);
  });

  it("cannot cancel after shipping", () => {
    const shipped: OrderState = { status: "processing", paymentStatus: "paid", fulfillmentStatus: "shipped" };
    expect(isCancellable(shipped)).toBe(false);
    expect(() => transitionOrder(shipped, "cancelled")).toThrow(InvalidTransitionError);
    expect(transitionOrder(fresh, "cancelled").status).toBe("cancelled");
  });

  it("pickup orders waiting at the store can still be cancelled", () => {
    expect(isCancellable({ status: "processing", paymentStatus: "paid", fulfillmentStatus: "ready_for_pickup" })).toBe(true);
  });

  it("editable only before shipping", () => {
    expect(isEditable(fresh)).toBe(true);
    expect(isEditable({ ...fresh, status: "processing", fulfillmentStatus: "packed" })).toBe(true);
    expect(isEditable({ ...fresh, status: "processing", fulfillmentStatus: "shipped" })).toBe(false);
    expect(isEditable({ ...fresh, status: "cancelled" })).toBe(false);
  });

  it("payment transitions", () => {
    expect(canTransitionPayment("pending", "paid")).toBe(true);
    expect(canTransitionPayment("authorized", "paid")).toBe(true);
    expect(canTransitionPayment("paid", "pending")).toBe(false);
    expect(canTransitionPayment("partially_refunded", "refunded")).toBe(true);
    expect(canTransitionPayment("refunded", "paid")).toBe(false);
    expect(canTransitionPayment("failed", "pending")).toBe(true);
    expect(canTransitionPayment("failed", "paid")).toBe(true);
    expect(canTransitionPayment("failed", "voided")).toBe(true);
  });

  it("refundable only when money was captured", () => {
    expect(isRefundable({ ...fresh, paymentStatus: "paid" })).toBe(true);
    expect(isRefundable({ ...fresh, paymentStatus: "partially_refunded" })).toBe(true);
    expect(isRefundable({ ...fresh, paymentStatus: "authorized" })).toBe(false);
  });

  it("fulfillment transitions", () => {
    expect(canTransitionFulfillment("unfulfilled", "packed")).toBe(true);
    expect(canTransitionFulfillment("packed", "ready_for_pickup")).toBe(true);
    expect(canTransitionFulfillment("ready_for_pickup", "picked_up")).toBe(true);
    expect(canTransitionFulfillment("delivered", "unfulfilled")).toBe(false);
  });
});

describe("SQL mirror (private.order_transition_ok)", () => {
  // The admin RPCs enforce the same state machine in Postgres; this keeps the
  // two copies identical.
  const sql = readFileSync(
    fileURLToPath(new URL("../../../supabase/migrations/20261216000100_admin_core.sql", import.meta.url)),
    "utf8",
  );
  const fn = sql.slice(sql.indexOf("function private.order_transition_ok"));
  for (const field of ["status", "payment_status", "fulfillment_status"] as const) {
    it(`${field} matches`, () => {
      const match = new RegExp(`when '${field}' then '(\\{[^']*\\})'::jsonb`).exec(fn);
      expect(match).not.toBeNull();
      const fromSql = JSON.parse(match?.[1] ?? "{}") as Record<string, string[]>;
      const table: Record<string, readonly string[]> = TRANSITIONS[field];
      const fromTs = Object.fromEntries(Object.entries(table).filter(([, to]) => to.length > 0));
      expect(fromSql).toEqual(fromTs);
    });
  }
});
