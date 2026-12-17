"use client";

import { Alert, Button, Input } from "@ecom/ui";
import { useState, useTransition } from "react";
import { forceLogout, saveCustomerInternal, setCustomerGroup, setCustomerStatus } from "@/app/actions/customers";
import { formText } from "@/lib/form-data";

type Msg = { tone: "success" | "error"; text: string } | null;

export function CustomerAccess({ profileId, status }: { profileId: string; status: string }) {
  const [pending, start] = useTransition();
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const blocked = status === "blocked";
  return (
    <div className="mt-3 space-y-2 border-t border-border pt-3">
      {!blocked && (
        <label className="flex flex-col gap-1 text-xs font-medium">
          Reason for blocking (audit log)
          <Input value={reason} onChange={(e) => { setReason(e.target.value); }} maxLength={500} className="h-9" />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={blocked ? "outline" : "destructive"}
          disabled={pending || (!blocked && !reason.trim())}
          onClick={() => { start(async () => {
              const r = await setCustomerStatus({ profileId, status: blocked ? "active" : "blocked", reason });
              setMsg(r.ok ? { tone: "success", text: r.message ?? "Saved." } : { tone: "error", text: r.error });
            }); }
          }
        >
          {blocked ? "Unblock" : "Block customer"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => { start(async () => {
              const r = await forceLogout({ profileId });
              setMsg(r.ok ? { tone: "success", text: r.message ?? "Done." } : { tone: "error", text: r.error });
            }); }
          }
        >
          Force logout
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">Blocking signs the customer out everywhere and refuses both login and checkout.</p>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
    </div>
  );
}

export function CustomerGroupForm({ profileId, groupId, groups, canEdit }: { profileId: string; groupId: string | null; groups: { id: string; name: string }[]; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  return (
    <section className="space-y-2 rounded-md border border-border p-4">
      <h2 className="font-medium">Customer group</h2>
      <select
        aria-label="Customer group"
        defaultValue={groupId ?? ""}
        disabled={!canEdit || pending}
        onChange={(e) => { start(async () => {
            const r = await setCustomerGroup({ profileId, groupId: e.target.value });
            setMsg(r.ok ? { tone: "success", text: r.message ?? "Saved." } : { tone: "error", text: r.error });
          }); }
        }
        className="h-9 w-full rounded-md border border-border bg-background px-2"
      >
        <option value="">No group</option>
        {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
      </select>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
    </section>
  );
}

export function CustomerInternalForm({ profileId, tags, notes, canEdit }: { profileId: string; tags: string[]; notes: string; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  return (
    <section className="space-y-2 rounded-md border border-border p-4">
      <h2 className="font-medium">Tags and internal notes</h2>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const tagList = formText(fd, "tags").split(",").map((t) => t.trim()).filter(Boolean);
          start(async () => {
            const r = await saveCustomerInternal({ profileId, tags: tagList, notes: formText(fd, "notes") });
            setMsg(r.ok ? { tone: "success", text: r.message ?? "Saved." } : { tone: "error", text: r.error });
          });
        }}
      >
        <label className="flex flex-col gap-1 text-xs font-medium">
          Tags (comma separated)
          <Input name="tags" defaultValue={tags.join(", ")} disabled={!canEdit} className="h-9" />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium">
          Notes (staff only)
          <textarea name="notes" defaultValue={notes} disabled={!canEdit} rows={4} maxLength={5000} className="rounded-md border border-border bg-background p-2 text-sm" />
        </label>
        {canEdit && <Button type="submit" size="sm" disabled={pending}>Save</Button>}
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      </form>
    </section>
  );
}
