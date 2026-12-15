import { z } from "zod";
import { cents, countryCode, uuid } from "./primitives";

export const addressInput = z.object({
  label: z.string().trim().max(50).default(""),
  fullName: z.string().trim().min(1).max(200),
  phone: z.string().trim().regex(/^\+[1-9][0-9]{6,14}$/, "Use international format").optional(),
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(1).max(100),
  region: z.string().trim().max(100).optional(),
  postalCode: z.string().trim().max(20).optional(),
  country: countryCode,
  isDefault: z.boolean().default(false),
});
export type AddressInput = z.infer<typeof addressInput>;

/** Account- or group-level delivery overrides (section 6). null = inherit. */
export const deliverySettingsInput = z
  .object({
    allowedMethodIds: z.array(uuid).max(50).nullable(),
    defaultMethodId: uuid.nullable(),
    feeOverrideCents: cents.nullable(),
    freeShipping: z.boolean(),
    codAllowed: z.boolean().nullable(),
    notes: z.string().max(2000).default(""),
  })
  .refine(
    (s) => s.defaultMethodId === null || s.allowedMethodIds === null || s.allowedMethodIds.includes(s.defaultMethodId),
    { error: "The default method must be one of the allowed methods", path: ["defaultMethodId"] },
  )
  .refine((s) => s.allowedMethodIds === null || s.allowedMethodIds.length > 0, {
    error: "Select at least one method, or choose 'inherit'",
    path: ["allowedMethodIds"],
  });
export type DeliverySettingsInput = z.infer<typeof deliverySettingsInput>;
