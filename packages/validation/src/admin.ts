import { z } from "zod";
import { checkoutAddress } from "./checkout";
import { cents, email, slug, uuid } from "./primitives";

/**
 * Admin inputs. Every admin route handler and server action parses with these
 * before calling the database, and the database functions validate again.
 */

const isoDate = z.iso.date();
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === "" || v === null ? undefined : v), schema.optional());

export const ORDER_STATUS_VALUES = ["pending", "confirmed", "processing", "completed", "cancelled"] as const;
export const PAYMENT_STATUS_VALUES = ["pending", "authorized", "paid", "partially_refunded", "refunded", "failed", "voided"] as const;
export const FULFILLMENT_STATUS_VALUES = [
  "unfulfilled", "packed", "shipped", "delivered", "ready_for_pickup", "picked_up", "returned", "cancelled",
] as const;
export const PAYMENT_PROVIDERS = ["stripe", "razorpay", "cod"] as const;
export const ONLINE_PAYMENT_PROVIDERS = ["stripe", "razorpay"] as const;
export const STOCK_REASON_CODES = ["received", "correction", "damaged", "lost", "returned", "transfer", "import"] as const;

// --------------------------------------------------------------------- lists

/** Opaque cursor for admin lists: the database's keyset cursor object, base64url JSON. */
const cursorObject = z.record(z.string().max(40), z.union([z.string().max(100), z.number()])).refine((o) => Object.keys(o).length <= 3);

export function encodeListCursor(cursor: Record<string, string | number> | null | undefined): string | null {
  return cursor ? Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url") : null;
}

/** Null for missing or tampered cursors (the list then starts from the top). */
export function decodeListCursor(raw: string | null | undefined): Record<string, string | number> | null {
  if (!raw || raw.length > 600) return null;
  try {
    const parsed = cursorObject.safeParse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const listLimit = z.coerce.number().int().min(1).max(200).default(50);

export const orderListFilters = z.object({
  status: optional(z.enum(ORDER_STATUS_VALUES)),
  payment_status: optional(z.enum(PAYMENT_STATUS_VALUES)),
  fulfillment_status: optional(z.enum(FULFILLMENT_STATUS_VALUES)),
  payment_provider: optional(z.enum(PAYMENT_PROVIDERS)),
  delivery_method_id: optional(uuid),
  profile_id: optional(uuid),
  from: optional(isoDate),
  to: optional(isoDate),
  q: optional(z.string().trim().max(100)),
});
export type OrderListFilters = z.infer<typeof orderListFilters>;

export const customerListFilters = z.object({
  q: optional(z.string().trim().max(100)),
  status: optional(z.enum(["active", "blocked"])),
  group_id: optional(uuid),
  tag: optional(z.string().trim().max(40)),
});
export type CustomerListFilters = z.infer<typeof customerListFilters>;

export const inventoryListFilters = z.object({
  q: optional(z.string().trim().max(100)),
  location_id: optional(uuid),
  stock: optional(z.enum(["low", "out"])),
  product_id: optional(uuid),
});
export type InventoryListFilters = z.infer<typeof inventoryListFilters>;

export const productListFilters = z.object({
  q: optional(z.string().trim().max(100)),
  status: optional(z.enum(["draft", "active", "archived"])),
  category_id: optional(uuid),
});
export type ProductListFilters = z.infer<typeof productListFilters>;

export const auditListFilters = z.object({
  actor_id: optional(uuid),
  entity_type: optional(z.string().trim().max(60)),
  entity_id: optional(z.string().trim().max(120)),
  action: optional(z.string().trim().max(80)),
  from: optional(isoDate),
  to: optional(isoDate),
});
export type AuditListFilters = z.infer<typeof auditListFilters>;

/**
 * Parses list query-string params: filters (empty values dropped), an opaque
 * cursor and a limit. Unknown params are ignored.
 */
export function parseListParams<S extends z.ZodObject>(schema: S, params: URLSearchParams) {
  const raw: Record<string, string> = {};
  for (const key of Object.keys(schema.shape)) {
    const v = params.get(key);
    if (v !== null && v !== "") raw[key] = v;
  }
  const filters = schema.safeParse(raw);
  return {
    filters: filters.success ? filters.data : null,
    error: filters.success ? null : (filters.error.issues[0]?.message ?? "Invalid filters"),
    cursor: decodeListCursor(params.get("cursor")),
    limit: listLimit.catch(50).parse(params.get("limit") ?? undefined),
  };
}

/** Drops undefined values: the shape the database list functions take as p_filters. */
export function toRpcFilters(filters: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(filters)) if (typeof v === "string" && v !== "") out[k] = v;
  return out;
}

// --------------------------------------------------------------------- orders

export const orderStatusUpdate = z.discriminatedUnion("field", [
  z.object({ field: z.literal("status"), ids: z.array(uuid).min(1).max(500), to: z.enum(["confirmed", "processing", "completed"]) }),
  z.object({
    field: z.literal("fulfillment_status"),
    ids: z.array(uuid).min(1).max(500),
    to: z.enum(["unfulfilled", "packed", "shipped", "ready_for_pickup", "delivered", "picked_up"]),
  }),
]);
export type OrderStatusUpdate = z.infer<typeof orderStatusUpdate>;

export const orderCancel = z.object({ orderId: uuid, reason: optional(z.string().trim().max(500)) });

export const orderNote = z.object({ orderId: uuid, note: z.string().trim().min(1, "Write a note").max(2000) });

export const refundCreate = z
  .object({
    orderId: uuid,
    amountCents: z.number().int().positive("Enter an amount").max(100_000_000),
    reason: z.string().trim().min(1, "Give a reason").max(500),
    idempotencyKey: uuid,
    restock: z.boolean().default(true),
    items: z.array(z.object({ order_item_id: uuid, qty: z.number().int().min(1).max(999) })).max(100).default([]),
  });
export type RefundCreate = z.infer<typeof refundCreate>;

export const orderAddressUpdate = z.object({
  orderId: uuid,
  kind: z.enum(["shipping", "billing"]),
  address: checkoutAddress,
});

export const orderDeliveryUpdate = z.object({
  orderId: uuid,
  methodId: uuid,
  slotId: optional(uuid),
  pickupLocationId: optional(uuid),
});

/** Settings → Payments: which gateway new checkouts use, and what is offered at all. */
export const paymentSettings = z.object({
  cardEnabled: z.boolean(),
  cardProvider: z.enum(ONLINE_PAYMENT_PROVIDERS),
  codEnabled: z.boolean(),
});
export type PaymentSettingsInput = z.infer<typeof paymentSettings>;

export const manualOrder = z
  .object({
    profileId: optional(uuid),
    contactEmail: optional(email),
    contactPhone: optional(z.string().trim().regex(/^\+[1-9][0-9]{6,14}$/, "Use international format, e.g. +14155550100")),
    items: z.array(z.object({ variant_id: uuid, qty: z.number().int().min(1).max(999) })).min(1, "Add at least one item").max(100),
    address: checkoutAddress,
    methodId: uuid,
    slotId: optional(uuid),
    pickupLocationId: optional(uuid),
    provider: z.enum(PAYMENT_PROVIDERS),
    discountCode: optional(z.string().trim().max(50)),
    note: optional(z.string().trim().max(1000)),
    expectedTotalCents: optional(cents),
    idempotencyKey: uuid,
  })
  .refine((o) => o.profileId !== undefined || o.contactEmail !== undefined || o.contactPhone !== undefined, {
    error: "Pick a customer or enter an email or phone",
    path: ["contactEmail"],
  });
export type ManualOrder = z.infer<typeof manualOrder>;

// --------------------------------------------------------------------- customers

export const customerStatusUpdate = z
  .object({ profileId: uuid, status: z.enum(["active", "blocked"]), reason: optional(z.string().trim().max(500)) })
  .refine((v) => v.status === "active" || (v.reason?.length ?? 0) > 0, { error: "Give a reason for blocking", path: ["reason"] });

export const customerTag = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9 _-]{0,39}$/, "Tags: letters, digits, spaces, - and _ (max 40)");

export const customerInternal = z.object({
  profileId: uuid,
  tags: z.array(customerTag).max(20).transform((t) => [...new Set(t)]),
  notes: z.string().max(5000).default(""),
});

export const customerGroupUpdate = z.object({ profileId: uuid, groupId: optional(uuid) });

export const accountDeliverySettings = z
  .object({
    allowed_method_ids: z.array(uuid).min(1, "Allow at least one method").max(20).nullable().default(null),
    default_method_id: uuid.nullable().default(null),
    fee_override_cents: cents.nullable().default(null),
    free_shipping: z.boolean().default(false),
    cod_allowed: z.boolean().nullable().default(null),
    notes: z.string().max(2000).default(""),
  })
  .refine((s) => !s.default_method_id || !s.allowed_method_ids || s.allowed_method_ids.includes(s.default_method_id), {
    error: "The default method must be one of the allowed methods",
    path: ["default_method_id"],
  });
export type AccountDeliverySettings = z.infer<typeof accountDeliverySettings>;

export const accountDeliveryTarget = z.union([
  z.object({ profile_ids: z.array(uuid).min(1).max(5000) }),
  z.object({ tag: customerTag }),
  z.object({ group_id: uuid }),
]);
export type AccountDeliveryTarget = z.infer<typeof accountDeliveryTarget>;

/**
 * CSV for bulk customer actions: one customer per line (or comma separated),
 * by email or id. A header row and blank cells are ignored.
 */
export function parseCustomerCsv(text: string, max = 5000): { ids: string[]; emails: string[]; invalid: string[] } {
  const ids = new Set<string>();
  const emails = new Set<string>();
  const invalid: string[] = [];
  const cells = text.split(/[\r\n,;\t]+/).map((c) => c.trim().replace(/^"|"$/g, "").trim()).filter(Boolean);
  for (const cell of cells) {
    if (/^(email|id|profile_id|customer)$/i.test(cell)) continue;
    if (uuid.safeParse(cell).success) ids.add(cell.toLowerCase());
    else {
      const e = email.safeParse(cell);
      if (e.success) emails.add(e.data);
      else invalid.push(cell);
    }
    if (ids.size + emails.size > max) break;
  }
  return { ids: [...ids], emails: [...emails], invalid: invalid.slice(0, 20) };
}

// --------------------------------------------------------------------- inventory

export const stockAdjust = z
  .object({
    variantId: uuid,
    locationId: uuid,
    mode: z.enum(["delta", "set"]),
    qty: z.number().int().min(-1_000_000).max(1_000_000),
    reasonCode: z.enum(STOCK_REASON_CODES),
    reason: z.string().trim().min(1, "Give a reason").max(500),
  })
  .refine((v) => (v.mode === "set" ? v.qty >= 0 : v.qty !== 0), { error: "Enter a quantity", path: ["qty"] });
export type StockAdjust = z.infer<typeof stockAdjust>;

// --------------------------------------------------------------------- catalog

const nullableText = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable().default(null));

export const productUpdate = z.object({
  id: uuid,
  title: z.string().trim().min(1, "Enter a title").max(200),
  slug,
  description: z.string().max(20_000).default(""),
  brand: nullableText(100),
  seo_title: nullableText(70),
  seo_description: nullableText(320),
  category_ids: z.array(uuid).max(20).default([]),
});
export type ProductUpdate = z.infer<typeof productUpdate>;

export const productCreate = productUpdate.omit({ id: true });

export const productPublish = z.object({
  id: uuid,
  status: z.enum(["draft", "active", "archived"]),
  publish_at: z.preprocess((v) => (v === "" ? null : v), z.iso.datetime({ offset: true }).nullable().default(null)),
});

const variantFields = z.object({
  id: uuid,
  sku: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/, "SKU: letters, digits, . _ -"),
  title: z.string().trim().max(200).default(""),
  price_cents: cents,
  compare_at_cents: cents.nullable().default(null),
  weight_g: z.number().int().min(0).max(1_000_000).default(0),
  is_active: z.boolean().default(true),
});
const compareAtAbovePrice = {
  check: (v: { compare_at_cents: number | null; price_cents: number }) => v.compare_at_cents === null || v.compare_at_cents > v.price_cents,
  params: { error: "Compare-at price must be higher than the price", path: ["compare_at_cents"] },
};
export const variantUpdate = variantFields.refine(compareAtAbovePrice.check, compareAtAbovePrice.params);
export const variantCreate = variantFields
  .omit({ id: true })
  .extend({ product_id: uuid })
  .refine(compareAtAbovePrice.check, compareAtAbovePrice.params);
export type VariantUpdate = z.infer<typeof variantUpdate>;

export const categoryInput = z.object({
  id: optional(uuid),
  name: z.string().trim().min(1, "Enter a name").max(120),
  slug,
  parent_id: optional(uuid),
  description: z.string().max(2000).default(""),
  sort_order: z.number().int().min(0).max(100_000).default(0),
  is_active: z.boolean().default(true),
});

export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"] as const;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export const imageUploadRequest = z.object({
  productId: uuid,
  fileName: z.string().trim().min(1).max(200),
  contentType: z.enum(IMAGE_TYPES, { error: "Use a JPEG, PNG, WebP or AVIF image" }),
  size: z.number().int().positive().max(MAX_IMAGE_BYTES, "Images can be at most 10 MB"),
});

export const imageAttach = z.object({
  productId: uuid,
  path: z.string().regex(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|avif)$/, "Invalid image path"),
  alt: z.string().trim().max(250).default(""),
  width: z.number().int().positive().max(20_000).nullable().default(null),
  height: z.number().int().positive().max(20_000).nullable().default(null),
});
export const imageAlt = z.object({ id: uuid, alt: z.string().trim().max(250) });

export const imageReorder = z.object({ productId: uuid, imageIds: z.array(uuid).min(1).max(50) });
