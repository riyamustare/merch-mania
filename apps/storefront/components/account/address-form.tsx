"use client";

import { Alert, Button, Field, Input } from "@ecom/ui";
import { useActionState } from "react";
import { addAddress } from "@/app/actions/addresses";
import { idle } from "@/lib/form-state";

const FIELDS = [
  ["label", "Label (e.g. Home)", "off"],
  ["fullName", "Full name", "name"],
  ["phone", "Phone (optional, +14155550100)", "tel"],
  ["line1", "Address", "address-line1"],
  ["line2", "Apartment, suite (optional)", "address-line2"],
  ["city", "City", "address-level2"],
  ["region", "State / region", "address-level1"],
  ["postalCode", "Postal code", "postal-code"],
  ["country", "Country code (e.g. US)", "country"],
] as const;

export function AddressForm() {
  const [state, action, pending] = useActionState(addAddress, idle);
  return (
    <form action={action} className="space-y-3" key={state.status === "success" ? state.message : "form"}>
      <div className="grid gap-3 sm:grid-cols-2">
        {FIELDS.map(([name, label, ac]) => (
          <Field key={name} id={`new-${name}`} label={label} errors={state.fieldErrors?.[name]}>
            <Input id={`new-${name}`} name={name} autoComplete={ac} aria-invalid={Boolean(state.fieldErrors?.[name])} />
          </Field>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="isDefault" /> Make this my default address
      </label>
      {state.message && <Alert tone={state.status === "error" ? "error" : "success"}>{state.message}</Alert>}
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save address"}</Button>
    </form>
  );
}
