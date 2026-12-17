"use client";

import { Alert, Button } from "@ecom/ui";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { publishProduct } from "@/app/actions/catalog";

/** datetime-local value (store-agnostic: the browser's zone) <-> ISO. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function PublishForm({ id, status, publishAt, canPublish, hasVariants }: { id: string; status: "draft" | "active" | "archived"; publishAt: string | null; canPublish: boolean; hasVariants: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [when, setWhen] = useState(toLocalInput(publishAt));

  const run = (next: "draft" | "active" | "archived", at: string | null) => { start(async () => {
      const r = await publishProduct({ id, status: next, publish_at: at });
      setMsg(r.ok ? { ok: true, text: r.message ?? "Saved." } : { ok: false, text: r.error });
      if (r.ok) router.refresh();
    }); };

  if (!canPublish) {
    return <p className="text-sm text-muted-foreground">Publishing needs the catalog.publish permission.</p>;
  }
  return (
    <div className="space-y-3" data-testid="publish-form">
      <div className="flex flex-wrap gap-2">
        {status !== "active" && (
          <Button size="sm" disabled={pending || !hasVariants} onClick={() => { run("active", null); }} title={hasVariants ? undefined : "Add a variant first"}>
            Publish now
          </Button>
        )}
        {status !== "draft" && <Button size="sm" variant="outline" disabled={pending} onClick={() => { run("draft", null); }}>Unpublish (draft)</Button>}
        {status !== "archived" && <Button size="sm" variant="ghost" disabled={pending} onClick={() => { run("archived", null); }}>Archive</Button>}
      </div>
      {status === "draft" && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run("draft", when ? new Date(when).toISOString() : null);
          }}
        >
          <label className="flex flex-col gap-1 text-xs font-medium">
            Publish automatically at
            <input type="datetime-local" value={when} onChange={(e) => { setWhen(e.target.value); }} className="h-9 rounded-md border border-border bg-background px-2 text-sm" />
          </label>
          <Button type="submit" size="sm" variant="outline" disabled={pending || !hasVariants}>{when ? "Schedule" : "Clear schedule"}</Button>
        </form>
      )}
      {msg && <Alert tone={msg.ok ? "success" : "error"}>{msg.text}</Alert>}
    </div>
  );
}
