export interface FormState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: Record<string, string[] | undefined>;
  /** Multi-step forms (phone OTP): which step to show next. */
  step?: "request" | "verify";
  /** Normalised phone number carried from the request step to the verify step. */
  phone?: string;
}

export const idle: FormState = { status: "idle" };

export function fail(message: string, extra: Partial<FormState> = {}): FormState {
  return { status: "error", message, ...extra };
}
