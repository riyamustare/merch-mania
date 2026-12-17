"use client";

import { Alert, Button, Input } from "@ecom/ui";
import { useState, useTransition } from "react";
import { saveAccountDelivery } from "@/app/actions/customers";
import { formText } from "@/lib/form-data";

export interface AccountDelivery {
  allowed_method_ids: string[] | null;
  default_method_id: string | null;
  fee_override_cents: number | null;
  free_shipping: boolean;
  cod_allowed: boolean | null;
  notes: string;
}

export interface MethodOption { id: string; name: string; type: string; is_active: boolean }

/** Reads the settings fields from a form (shared with the bulk page). */
export function readDeliverySettings(fd: FormData) {
  const allowed = fd.getAll("allowed").map(String);
  const restrict = fd.get("restrict") === "on";
  const fee = formText(fd, "fee").trim();
  const cod = formText(fd, "cod");
  return {
    allowed_method_ids: restrict ? allowed : null,
    default_method_id: formText(fd, "default") || null,
    fee_override_cents: fee === "" ? null : Math.round(Number(fee) * 100),
    free_shipping: fd.get("free") === "on",
    cod_allowed: cod === "" ? null : cod === "allow",
    notes: formText(fd, "notes"),
  };
}

export function DeliverySettingsFields({ methods, settings, disabled }: { methods: MethodOption[]; settings: AccountDelivery | null; disabled?: boolean }) {
  const [restrict, setRestrict] = useState(!!settings?.allowed_method_ids);
  return (
    <div className="space-y-3 text-sm">
      <label className="flex items-center gap-2">
        <input type="checkbox" name="restrict" checked={restrict} onChange={(e) => { setRestrict(e.target.checked); }} disabled={disabled} />
        Restrict to specific delivery methods
      </label>
      {restrict && (
        <fieldset className="grid gap-1 pl-6 sm:grid-cols-2" aria-label="Allowed delivery methods">
          {methods.map((m) => (
            <label key={m.id} className="flex items-center gap-2">
              <input type="checkbox" name="allowed" value={m.id} defaultChecked={settings?.allowed_method_ids?.includes(m.id) ?? false} disabled={disabled} />
              {m.name}{!m.is_active ? " (inactive)" : ""}
            </label>
          ))}
        </fieldset>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-xs font-medium">
          Default method
          <select name="default" defaultValue={settings?.default_method_id ?? ""} disabled={disabled} className="h-9 rounded-md border border-border bg-background px-2 text-sm">
            <option value="">Store default</option>
            {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium">
          Fee override (blank = normal fees)
          <Input name="fee" inputMode="decimal" defaultValue={settings?.fee_override_cents != null ? (settings.fee_override_cents / 100).toFixed(2) : ""} disabled={disabled} className="h-9" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium">
          Cash on delivery
          <select name="cod" defaultValue={settings?.cod_allowed == null ? "" : settings.cod_allowed ? "allow" : "block"} disabled={disabled} className="h-9 rounded-md border border-border bg-background px-2 text-sm">
            <option value="">Store / group default</option>
            <option value="allow">Allowed</option>
            <option value="block">Blocked</option>
          </select>
        </label>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" name="free" defaultChecked={settings?.free_shipping ?? false} disabled={disabled} />
        Free shipping
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        Internal notes
        <textarea name="notes" defaultValue={settings?.notes ?? ""} rows={2} maxLength={2000} disabled={disabled} className="rounded-md border border-border bg-background p-2 text-sm" />
      </label>
    </div>
  );
}

/** Account delivery settings (spec section 6): these override group and store rules at checkout. */
export function AccountDeliveryForm({ profileId, methods, settings, canEdit }: { profileId: string; methods: MethodOption[]; settings: AccountDelivery | null; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  return (
    <section className="space-y-3 rounded-md border border-border p-4" aria-labelledby="delivery-settings">
      <div>
        <h2 id="delivery-settings" className="text-sm font-medium">Account delivery settings</h2>
        <p className="text-xs text-muted-foreground">Override the store and group rules for this customer at checkout (and on phone orders).</p>
      </div>
      <form
        data-testid="account-delivery-form"
        onSubmit={(e) => {
          e.preventDefault();
          const settingsInput = readDeliverySettings(new FormData(e.currentTarget));
          start(async () => {
            const r = await saveAccountDelivery({ profileId, settings: settingsInput });
            setMsg(r.ok ? { tone: "success", text: r.message ?? "Saved." } : { tone: "error", text: r.error });
          });
        }}
        className="space-y-3"
      >
        <DeliverySettingsFields methods={methods} settings={settings} disabled={!canEdit} />
        {canEdit && (
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={pending}>Save delivery settings</Button>
            {settings && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => { start(async () => {
                    const r = await saveAccountDelivery({ profileId, settings: null });
                    setMsg(r.ok ? { tone: "success", text: r.message ?? "Removed." } : { tone: "error", text: r.error });
                  }); }
                }
              >
                Remove overrides
              </Button>
            )}
          </div>
        )}
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      </form>
    </section>
  );
}
