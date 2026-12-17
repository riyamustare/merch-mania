import { describe, expect, it } from "vitest";
import {
  accountDeliverySettings,
  accountDeliveryTarget,
  customerInternal,
  customerStatusUpdate,
  decodeListCursor,
  encodeListCursor,
  imageUploadRequest,
  manualOrder,
  orderListFilters,
  orderStatusUpdate,
  parseCustomerCsv,
  parseListParams,
  productPublish,
  productUpdate,
  refundCreate,
  stockAdjust,
  toRpcFilters,
  variantUpdate,
  variantCreate,
  imageAttach,
} from "./admin";

const id = "3f1c1c5e-8a6b-4c1e-9f1a-2b3c4d5e6f70";
const id2 = "4f1c1c5e-8a6b-4c1e-9f1a-2b3c4d5e6f71";
const address = { fullName: "Ann", line1: "1 Main St", city: "SF", country: "us" };

describe("list params", () => {
  it("round-trips opaque cursors and rejects tampering", () => {
    const c = encodeListCursor({ placed_at: "2026-12-01T00:00:00Z", id });
    expect(decodeListCursor(c)).toEqual({ placed_at: "2026-12-01T00:00:00Z", id });
    expect(encodeListCursor(null)).toBeNull();
    expect(decodeListCursor(null)).toBeNull();
    expect(decodeListCursor("not-base64-json")).toBeNull();
    expect(decodeListCursor("x".repeat(700))).toBeNull();
    expect(decodeListCursor(Buffer.from(JSON.stringify({ a: 1, b: 2, c: 3, d: 4 })).toString("base64url"))).toBeNull();
  });

  it("parses filters, dropping empty values, with a bounded limit", () => {
    const p = parseListParams(orderListFilters, new URLSearchParams("status=pending&q=&from=2026-12-01&limit=1000&junk=1"));
    expect(p.filters).toEqual({ status: "pending", from: "2026-12-01" });
    expect(p.limit).toBe(50);
    expect(p.cursor).toBeNull();
    expect(parseListParams(orderListFilters, new URLSearchParams("limit=20")).limit).toBe(20);
    const bad = parseListParams(orderListFilters, new URLSearchParams("status=lost"));
    expect(bad.filters).toBeNull();
    expect(bad.error).toBeTruthy();
    expect(toRpcFilters({ a: "x", b: undefined, c: "" })).toEqual({ a: "x" });
  });
});

describe("orders", () => {
  it("status updates are limited to manual moves", () => {
    expect(orderStatusUpdate.safeParse({ field: "status", ids: [id], to: "processing" }).success).toBe(true);
    expect(orderStatusUpdate.safeParse({ field: "status", ids: [id], to: "cancelled" }).success).toBe(false);
    expect(orderStatusUpdate.safeParse({ field: "fulfillment_status", ids: [id], to: "shipped" }).success).toBe(true);
    expect(orderStatusUpdate.safeParse({ field: "fulfillment_status", ids: [], to: "shipped" }).success).toBe(false);
  });

  it("refunds need an amount and a reason", () => {
    const ok = refundCreate.parse({ orderId: id, amountCents: 100, reason: "Damaged", idempotencyKey: id2 });
    expect(ok).toMatchObject({ restock: true, items: [] });
    expect(refundCreate.safeParse({ orderId: id, amountCents: 0, reason: "x", idempotencyKey: id2 }).success).toBe(false);
    expect(refundCreate.safeParse({ orderId: id, amountCents: 5, reason: " ", idempotencyKey: id2 }).success).toBe(false);
  });

  it("manual orders need a customer or contact", () => {
    const base = { items: [{ variant_id: id, qty: 1 }], address, methodId: id, provider: "cod", idempotencyKey: id2 };
    expect(manualOrder.safeParse(base).success).toBe(false);
    expect(manualOrder.safeParse({ ...base, contactPhone: "+14155550100" }).success).toBe(true);
    expect(manualOrder.safeParse({ ...base, profileId: id, slotId: "" }).data?.slotId).toBeUndefined();
    expect(manualOrder.safeParse({ ...base, contactEmail: "A@Example.com" }).data?.contactEmail).toBe("a@example.com");
  });
});

describe("customers", () => {
  it("blocking needs a reason", () => {
    expect(customerStatusUpdate.safeParse({ profileId: id, status: "blocked" }).success).toBe(false);
    expect(customerStatusUpdate.safeParse({ profileId: id, status: "blocked", reason: "Fraud" }).success).toBe(true);
    expect(customerStatusUpdate.safeParse({ profileId: id, status: "active" }).success).toBe(true);
  });

  it("normalises tags", () => {
    expect(customerInternal.parse({ profileId: id, tags: ["VIP", "vip", "Trade"] }).tags).toEqual(["vip", "trade"]);
    expect(customerInternal.safeParse({ profileId: id, tags: ["<script>"] }).success).toBe(false);
  });

  it("account delivery settings: default must be allowed", () => {
    expect(accountDeliverySettings.parse({})).toMatchObject({ allowed_method_ids: null, free_shipping: false });
    expect(accountDeliverySettings.safeParse({ allowed_method_ids: [id], default_method_id: id2 }).success).toBe(false);
    expect(accountDeliverySettings.safeParse({ allowed_method_ids: [id], default_method_id: id }).success).toBe(true);
    expect(accountDeliverySettings.safeParse({ default_method_id: id2 }).success).toBe(true);
    expect(accountDeliveryTarget.safeParse({ tag: "wholesale" }).success).toBe(true);
    expect(accountDeliveryTarget.safeParse({ group_id: id }).success).toBe(true);
    expect(accountDeliveryTarget.safeParse({ profile_ids: [] }).success).toBe(false);
  });

  it("parses customer CSVs by email or id", () => {
    const r = parseCustomerCsv(`email\n"A@example.com"\n${id.toUpperCase()}, b@example.com;nope\n\n`);
    expect(r.emails).toEqual(["a@example.com", "b@example.com"]);
    expect(r.ids).toEqual([id]);
    expect(r.invalid).toEqual(["nope"]);
    expect(parseCustomerCsv("a@x.io,b@x.io,c@x.io", 1).emails.length).toBe(2);
  });
});

describe("inventory and catalog", () => {
  it("stock adjustments", () => {
    expect(stockAdjust.safeParse({ variantId: id, locationId: id2, mode: "delta", qty: -3, reasonCode: "damaged", reason: "Broken" }).success).toBe(true);
    expect(stockAdjust.safeParse({ variantId: id, locationId: id2, mode: "delta", qty: 0, reasonCode: "damaged", reason: "x" }).success).toBe(false);
    expect(stockAdjust.safeParse({ variantId: id, locationId: id2, mode: "set", qty: -1, reasonCode: "correction", reason: "x" }).success).toBe(false);
  });

  it("product, variant, publish and image inputs", () => {
    expect(productUpdate.parse({ id, title: "T", slug: "t", brand: " ", seo_title: "S" })).toMatchObject({ brand: null, seo_title: "S", category_ids: [] });
    expect(productUpdate.safeParse({ id, title: "T", slug: "t", seo_title: "x".repeat(71) }).success).toBe(false);
    expect(variantUpdate.safeParse({ id, sku: "ab-1", price_cents: 100, compare_at_cents: 90 }).success).toBe(false);
    expect(variantUpdate.parse({ id, sku: "ab-1", price_cents: 100 }).sku).toBe("AB-1");
    expect(variantCreate.safeParse({ product_id: id, sku: "X", price_cents: 100, compare_at_cents: 100 }).success).toBe(false);
    expect(variantCreate.parse({ product_id: id, sku: "x-2", price_cents: 100 })).toMatchObject({ sku: "X-2", is_active: true });
    expect(imageAttach.safeParse({ productId: id, path: `${id}/${id}.webp` }).success).toBe(true);
    expect(imageAttach.safeParse({ productId: id, path: `../${id}.webp` }).success).toBe(false);
    expect(imageAttach.safeParse({ productId: id, path: `${id}/${id}.svg` }).success).toBe(false);
    expect(productPublish.parse({ id, status: "active", publish_at: "" }).publish_at).toBeNull();
    expect(productPublish.safeParse({ id, status: "draft", publish_at: "2026-12-20T10:00:00+01:00" }).success).toBe(true);
    expect(imageUploadRequest.safeParse({ productId: id, fileName: "a.gif", contentType: "image/gif", size: 10 }).success).toBe(false);
    expect(imageUploadRequest.safeParse({ productId: id, fileName: "a.png", contentType: "image/png", size: 11 * 1024 * 1024 }).success).toBe(false);
  });
});
