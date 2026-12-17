"use client";

import { Alert, Button, Input } from "@ecom/ui";
import { useState, useTransition } from "react";
import { bulkApplyAccountDelivery } from "@/app/actions/customers";
import { DeliverySettingsFields, readDeliverySettings, type MethodOption } from "../[id]/account-delivery-form";
import { formText } from "@/lib/form-data";

export function BulkDeliveryForm({ groups, methods }: { groups: { id: string; name: string }[]; methods: MethodOption[] }) {
  const [by, setBy] = useState<"tag" | "group" | "csv">("tag");
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: "success" | "error" | "warning"; text: string } | null>(null);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fd = new FormData(form);
        const submitter = (e.nativeEvent).submitter as HTMLButtonElement | null;
        start(async () => {
          const file = fd.get("file");
          const csv = file instanceof File && file.size > 0 ? await file.text() : formText(fd, "csvText");
          const r = await bulkApplyAccountDelivery({
            by,
            tag: formText(fd, "tag"),
            groupId: formText(fd, "groupId"),
            csv,
            clear: submitter?.value === "clear",
            settings: readDeliverySettings(fd),
          });
          if (!r.ok) setMsg({ tone: "error", text: r.error });
          else setMsg({ tone: r.data.invalid.length ? "warning" : "success", text: `${r.message ?? "Done."}${r.data.invalid.length ? ` Ignored: ${r.data.invalid.join(", ")}` : ""}` });
        });
      }}
    >
      <fieldset className="space-y-2 rounded-md border border-border p-4">
        <legend className="px-1 text-sm font-medium">Customers</legend>
        <div className="flex gap-4 text-sm">
          {(["tag", "group", "csv"] as const).map((v) => (
            <label key={v} className="flex items-center gap-2">
              <input type="radio" name="by" value={v} checked={by === v} onChange={() => { setBy(v); }} />
              {v === "tag" ? "By tag" : v === "group" ? "By group" : "From CSV"}
            </label>
          ))}
        </div>
        {by === "tag" && <Input name="tag" aria-label="Tag" placeholder="e.g. wholesale" className="h-9" />}
        {by === "group" && (
          <select name="groupId" aria-label="Group" className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm">
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        )}
        {by === "csv" && (
          <div className="space-y-2">
            <input type="file" name="file" accept=".csv,text/csv,text/plain" aria-label="CSV file" className="text-sm" />
            <textarea name="csvText" rows={4} placeholder="…or paste emails / customer ids, one per line" className="w-full rounded-md border border-border bg-background p-2 text-sm" />
          </div>
        )}
      </fieldset>
      <fieldset className="rounded-md border border-border p-4">
        <legend className="px-1 text-sm font-medium">Settings to apply</legend>
        <DeliverySettingsFields methods={methods} settings={null} />
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" value="apply" disabled={pending}>{pending ? "Applying…" : "Apply settings"}</Button>
        <Button type="submit" value="clear" variant="outline" disabled={pending}>Remove their overrides</Button>
      </div>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
    </form>
  );
}
