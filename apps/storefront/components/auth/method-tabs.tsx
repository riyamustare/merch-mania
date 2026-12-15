"use client";

import { cn } from "@ecom/ui";
import { useState, type ReactNode } from "react";

/** Accessible tabs between the enabled login methods (only rendered when both are on). */
export function MethodTabs({ email, phone }: { email: ReactNode; phone: ReactNode }) {
  const [tab, setTab] = useState<"email" | "phone">("email");
  return (
    <div>
      <div role="tablist" aria-label="Sign-in method" className="mb-4 grid grid-cols-2 rounded-md border border-border p-1">
        {(["email", "phone"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            id={`tab-${t}`}
            aria-selected={tab === t}
            aria-controls={`panel-${t}`}
            onClick={() => { setTab(t); }}
            className={cn("rounded px-3 py-1.5 text-sm", tab === t ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
          >
            {t === "email" ? "Email" : "Phone"}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="panel-email" aria-labelledby="tab-email" hidden={tab !== "email"}>{email}</div>
      <div role="tabpanel" id="panel-phone" aria-labelledby="tab-phone" hidden={tab !== "phone"}>{phone}</div>
    </div>
  );
}
