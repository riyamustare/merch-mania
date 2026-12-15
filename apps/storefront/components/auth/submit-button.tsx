"use client";

import { Button } from "@ecom/ui";
import type { ReactNode } from "react";

export function SubmitButton({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <Button type="submit" className="w-full" disabled={pending} aria-busy={pending}>
      {pending ? "Please wait…" : children}
    </Button>
  );
}
