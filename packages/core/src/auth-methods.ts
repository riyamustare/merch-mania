/**
 * Shopper login-method rules. The database (hooks + admin_update_auth_settings)
 * is the final authority; this module gives the apps the same answers up
 * front so the UI only shows what will work and server actions fail fast.
 */
export type LoginMethod = "email" | "phone";
export type AuthIntent = "signin" | "signup";

export interface AuthSettings {
  emailEnabled: boolean;
  phoneEnabled: boolean;
  emailSignupEnabled: boolean;
  phoneSignupEnabled: boolean;
  signupEnabled: boolean;
  requireEmailVerification: boolean;
  requirePhoneVerification: boolean;
}

export interface AuthMethodImpact {
  totalCustomers: number;
  emailCapable: number;
  phoneCapable: number;
  emailOnly: number;
  phoneOnly: number;
  both: number;
}

export function isMethodAllowed(s: AuthSettings, method: LoginMethod, intent: AuthIntent): boolean {
  const enabled = method === "email" ? s.emailEnabled : s.phoneEnabled;
  if (!enabled) return false;
  if (intent === "signin") return true;
  return s.signupEnabled && (method === "email" ? s.emailSignupEnabled : s.phoneSignupEnabled);
}

export function allowedMethods(s: AuthSettings, intent: AuthIntent): LoginMethod[] {
  return (["email", "phone"] as const).filter((m) => isMethodAllowed(s, m, intent));
}

export function methodDisabledMessage(method: LoginMethod, intent: AuthIntent): string {
  const what = method === "email" ? "email" : "phone";
  return intent === "signin" ? `Sign in with ${what} is currently disabled.` : `Sign up with ${what} is currently disabled.`;
}

export const CONFIRMATION_PHRASE: Record<LoginMethod, string> = {
  email: "DISABLE EMAIL",
  phone: "DISABLE PHONE",
};

export interface LockoutWarning {
  method: LoginMethod;
  affectedCustomers: number;
  confirmationPhrase: string;
}

/**
 * Lock-out warnings for a proposed change: fully disabling a method that some
 * customers use exclusively. Grace mode (signups off) never locks anyone out.
 */
export function lockoutWarnings(current: AuthSettings, next: AuthSettings, impact: AuthMethodImpact): LockoutWarning[] {
  const warnings: LockoutWarning[] = [];
  if (current.emailEnabled && !next.emailEnabled && impact.emailOnly > 0) {
    warnings.push({ method: "email", affectedCustomers: impact.emailOnly, confirmationPhrase: CONFIRMATION_PHRASE.email });
  }
  if (current.phoneEnabled && !next.phoneEnabled && impact.phoneOnly > 0) {
    warnings.push({ method: "phone", affectedCustomers: impact.phoneOnly, confirmationPhrase: CONFIRMATION_PHRASE.phone });
  }
  return warnings;
}

/** The phrase the admin must type for this change, or null if none is needed. */
export function requiredConfirmation(current: AuthSettings, next: AuthSettings, impact: AuthMethodImpact): string | null {
  // At most one method can be disabled at a time (one must stay on).
  return lockoutWarnings(current, next, impact)[0]?.confirmationPhrase ?? null;
}
