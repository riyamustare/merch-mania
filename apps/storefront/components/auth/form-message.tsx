import { Alert } from "@ecom/ui";
import type { FormState } from "@/lib/form-state";

export function FormMessage({ state }: { state: FormState }) {
  if (!state.message) return null;
  return <Alert tone={state.status === "error" ? "error" : state.status === "success" ? "success" : "info"}>{state.message}</Alert>;
}
