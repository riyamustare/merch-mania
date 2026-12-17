"use client";

import { Alert } from "@ecom/ui";
import { useState, useTransition } from "react";
import { adjustStock } from "@/app/actions/inventory";
import { AdjustForm } from "../adjust-form";

export function VariantAdjust({ variantId, locations }: { variantId: string; locations: { id: string; name: string }[] }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  return (
    <section className="space-y-2 rounded-md border border-border p-4">
      <h2 className="text-sm font-medium">Adjust stock</h2>
      <AdjustForm
        variantId={variantId}
        locations={locations}
        pending={pending}
        onSubmit={(input) => { start(async () => {
            const r = await adjustStock(input);
            setMsg(r.ok ? { tone: "success", text: r.message ?? "Saved." } : { tone: "error", text: r.error });
          }); }
        }
      />
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
    </section>
  );
}
