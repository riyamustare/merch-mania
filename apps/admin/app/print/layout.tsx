import type { ReactNode } from "react";
import { requireStaff } from "@/lib/staff";

// Print documents: no admin chrome; staff session still required.
export default async function PrintLayout({ children }: { children: ReactNode }) {
  await requireStaff();
  return <div className="mx-auto max-w-3xl bg-white p-8 text-black print:p-0">{children}</div>;
}
