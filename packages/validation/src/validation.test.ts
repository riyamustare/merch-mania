import { describe, expect, it } from "vitest";
import {
  addressInput,
  authSettingsUpdate,
  decodeCursor,
  deliverySettingsInput,
  email,
  emailSignIn,
  emailSignUp,
  encodeCursor,
  listQuery,
  otpCode,
  password,
  phoneE164,
  phoneOtpRequest,
} from "./index";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("email", () => {
  it("trims and lowercases", () => {
    expect(email.parse("  Jane@Example.COM ")).toBe("jane@example.com");
  });
  it("rejects garbage", () => {
    expect(email.safeParse("not-an-email").success).toBe(false);
  });
});

describe("password policy", () => {
  it.each([
    ["short1", false],
    ["allletters", false],
    ["12345678", false],
    ["passw0rd1", true],
    ["a".repeat(72) + "1", false],
  ])("%s -> %s", (value, ok) => {
    expect(password.safeParse(value).success).toBe(ok);
  });
});

describe("phoneE164", () => {
  it("normalises national numbers with a default country", () => {
    expect(phoneE164({ defaultCountry: "US" }).parse("(415) 555-2671")).toBe("+14155552671");
  });
  it("accepts international format", () => {
    expect(phoneE164().parse("+44 20 7946 0958")).toBe("+442079460958");
  });
  it("rejects invalid numbers", () => {
    expect(phoneE164({ defaultCountry: "US" }).safeParse("123").success).toBe(false);
  });
  it("rejects empty input", () => {
    expect(phoneE164().safeParse("   ").success).toBe(false);
  });
  it("enforces allowed countries", () => {
    const schema = phoneE164({ allowedCountries: ["US", "CA"] });
    expect(schema.safeParse("+14155552671").success).toBe(true);
    expect(schema.safeParse("+442079460958").success).toBe(false);
  });
  it("is used by phoneOtpRequest", () => {
    expect(phoneOtpRequest({ defaultCountry: "US" }).parse({ phone: "415 555 2671" }).phone).toBe("+14155552671");
  });
});

describe("auth forms", () => {
  it("sign up validates email + password", () => {
    expect(emailSignUp.safeParse({ email: "a@b.co", password: "passw0rd1" }).success).toBe(true);
    expect(emailSignUp.safeParse({ email: "a@b.co", password: "weak" }).success).toBe(false);
  });
  it("sign in does not apply the password policy (old passwords still work)", () => {
    expect(emailSignIn.safeParse({ email: "a@b.co", password: "x" }).success).toBe(true);
  });
  it("otp must be 6 digits", () => {
    expect(otpCode.safeParse("123456").success).toBe(true);
    expect(otpCode.safeParse("12345a").success).toBe(false);
  });
});

describe("authSettingsUpdate", () => {
  const base = {
    emailEnabled: true,
    phoneEnabled: true,
    emailSignupEnabled: true,
    phoneSignupEnabled: true,
    requireEmailVerification: true,
    requirePhoneVerification: true,
    signupEnabled: true,
  };
  it("accepts a valid config", () => {
    expect(authSettingsUpdate.safeParse(base).success).toBe(true);
  });
  it("requires at least one login method", () => {
    const r = authSettingsUpdate.safeParse({
      ...base,
      emailEnabled: false,
      phoneEnabled: false,
      emailSignupEnabled: false,
      phoneSignupEnabled: false,
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain("At least one login method must stay enabled");
  });
  it("supports grace mode (enabled, signups closed)", () => {
    expect(authSettingsUpdate.safeParse({ ...base, phoneSignupEnabled: false }).success).toBe(true);
  });
  it("rejects signups for a disabled method", () => {
    expect(authSettingsUpdate.safeParse({ ...base, phoneEnabled: false }).success).toBe(false);
    expect(authSettingsUpdate.safeParse({ ...base, emailEnabled: false }).success).toBe(false);
  });
});

describe("keyset cursor", () => {
  it("round-trips", () => {
    const c = { k: "2026-01-01T00:00:00.000Z", id: A };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
  });
  it("returns null for missing/tampered cursors", () => {
    expect(decodeCursor(undefined)).toBeNull();
    expect(decodeCursor("not base64 json")).toBeNull();
    expect(decodeCursor(Buffer.from('{"k":1,"id":"nope"}').toString("base64url"))).toBeNull();
  });
  it("list query clamps page size", () => {
    expect(listQuery.parse({}).limit).toBe(25);
    expect(listQuery.parse({ limit: "50" }).limit).toBe(50);
    expect(listQuery.safeParse({ limit: 1000 }).success).toBe(false);
  });
});

describe("addressInput", () => {
  it("parses a minimal address", () => {
    const a = addressInput.parse({ fullName: "Jane", line1: "1 Main St", city: "Oakland", country: "US" });
    expect(a.isDefault).toBe(false);
  });
  it("rejects lowercase country codes", () => {
    expect(addressInput.safeParse({ fullName: "J", line1: "1", city: "x", country: "us" }).success).toBe(false);
  });
});

describe("deliverySettingsInput", () => {
  const base = { allowedMethodIds: null, defaultMethodId: null, feeOverrideCents: null, freeShipping: false, codAllowed: null };
  it("accepts inherit-everything", () => {
    expect(deliverySettingsInput.safeParse(base).success).toBe(true);
  });
  it("default must be among allowed", () => {
    expect(deliverySettingsInput.safeParse({ ...base, allowedMethodIds: [A], defaultMethodId: B }).success).toBe(false);
    expect(deliverySettingsInput.safeParse({ ...base, allowedMethodIds: [A], defaultMethodId: A }).success).toBe(true);
  });
  it("empty allowed list is rejected (use null to inherit)", () => {
    expect(deliverySettingsInput.safeParse({ ...base, allowedMethodIds: [] }).success).toBe(false);
  });
});
