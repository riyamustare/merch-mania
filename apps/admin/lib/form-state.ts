export interface FormState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: Record<string, string[] | undefined>;
}
export const idle: FormState = { status: "idle" };
export function fail(message: string, extra: Partial<FormState> = {}): FormState {
  return { status: "error", message, ...extra };
}
