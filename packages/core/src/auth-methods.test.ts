import { describe, expect, it } from "vitest";
import {
  allowedMethods,
  isMethodAllowed,
  lockoutWarnings,
  methodDisabledMessage,
  requiredConfirmation,
  type AuthMethodImpact,
  type AuthSettings,
} from "./auth-methods";

const on: AuthSettings = {
  emailEnabled: true,
  phoneEnabled: true,
  emailSignupEnabled: true,
  phoneSignupEnabled: true,
  signupEnabled: true,
  requireEmailVerification: true,
  requirePhoneVerification: true,
};
const impact: AuthMethodImpact = { totalCustomers: 100, emailCapable: 80, phoneCapable: 50, emailOnly: 50, phoneOnly: 20, both: 30 };

describe("isMethodAllowed / allowedMethods", () => {
  it("everything on", () => {
    expect(allowedMethods(on, "signin")).toEqual(["email", "phone"]);
    expect(allowedMethods(on, "signup")).toEqual(["email", "phone"]);
  });
  it("disabled method is gone for signin and signup", () => {
    const s = { ...on, phoneEnabled: false, phoneSignupEnabled: false };
    expect(allowedMethods(s, "signin")).toEqual(["email"]);
    expect(allowedMethods(s, "signup")).toEqual(["email"]);
  });
  it("grace mode keeps signin, closes signup", () => {
    const s = { ...on, phoneSignupEnabled: false };
    expect(isMethodAllowed(s, "phone", "signin")).toBe(true);
    expect(isMethodAllowed(s, "phone", "signup")).toBe(false);
  });
  it("global signup switch", () => {
    expect(allowedMethods({ ...on, signupEnabled: false }, "signup")).toEqual([]);
    expect(allowedMethods({ ...on, signupEnabled: false }, "signin")).toEqual(["email", "phone"]);
  });
  it("messages", () => {
    expect(methodDisabledMessage("phone", "signin")).toBe("Sign in with phone is currently disabled.");
    expect(methodDisabledMessage("email", "signup")).toBe("Sign up with email is currently disabled.");
  });
});

describe("lockoutWarnings", () => {
  it("warns when disabling a method with exclusive users", () => {
    const next = { ...on, phoneEnabled: false, phoneSignupEnabled: false };
    expect(lockoutWarnings(on, next, impact)).toEqual([{ method: "phone", affectedCustomers: 20, confirmationPhrase: "DISABLE PHONE" }]);
    expect(requiredConfirmation(on, next, impact)).toBe("DISABLE PHONE");
  });
  it("email warning", () => {
    const next = { ...on, emailEnabled: false, emailSignupEnabled: false };
    expect(requiredConfirmation(on, next, impact)).toBe("DISABLE EMAIL");
  });
  it("no warning for grace mode", () => {
    expect(lockoutWarnings(on, { ...on, phoneSignupEnabled: false }, impact)).toEqual([]);
    expect(requiredConfirmation(on, { ...on, phoneSignupEnabled: false }, impact)).toBeNull();
  });
  it("no warning when nobody depends exclusively on the method", () => {
    expect(lockoutWarnings(on, { ...on, phoneEnabled: false, phoneSignupEnabled: false }, { ...impact, phoneOnly: 0 })).toEqual([]);
  });
  it("no warning when the method was already off", () => {
    const off = { ...on, phoneEnabled: false, phoneSignupEnabled: false };
    expect(lockoutWarnings(off, off, impact)).toEqual([]);
  });
});
