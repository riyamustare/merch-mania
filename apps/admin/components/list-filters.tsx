"use client";

import { Button, Input } from "@ecom/ui";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { formText } from "@/lib/form-data";

export interface FilterField {
  name: string;
  label: string;
  type?: "text" | "date" | "select";
  options?: { value: string; label: string }[];
  placeholder?: string;
}

/** Filters live in the URL (shareable, back-button friendly); lists re-query on change. */
export function ListFilters({ fields, children }: { fields: FilterField[]; children?: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  return (
    <form
      role="search"
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const next = new URLSearchParams();
        for (const f of fields) {
          const v = formText(fd, f.name).trim();
          if (v) next.set(f.name, v);
        }
        router.replace(`${pathname}${next.size ? `?${next.toString()}` : ""}`);
      }}
    >
      {fields.map((f) => (
        <label key={f.name} className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          {f.label}
          {f.type === "select" ? (
            <select
              name={f.name}
              defaultValue={params.get(f.name) ?? ""}
              className="h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground"
            >
              <option value="">Any</option>
              {f.options?.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          ) : (
            <Input
              name={f.name}
              type={f.type ?? "text"}
              defaultValue={params.get(f.name) ?? ""}
              placeholder={f.placeholder}
              className="h-9 w-auto min-w-36"
            />
          )}
        </label>
      ))}
      <Button type="submit" size="sm">Apply</Button>
      {params.size > 0 && (
        <Button type="button" size="sm" variant="ghost" onClick={() => { router.replace(pathname); }}>
          Clear
        </Button>
      )}
      {children}
    </form>
  );
}
