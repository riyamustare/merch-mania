"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-renders the page every few seconds while e.g. a payment is settling. */
export function RefreshWhile({ active, intervalMs = 3000, maxTimes = 20 }: { active: boolean; intervalMs?: number; maxTimes?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    let n = 0;
    const t = setInterval(() => {
      n += 1;
      if (n > maxTimes) clearInterval(t);
      else router.refresh();
    }, intervalMs);
    return () => { clearInterval(t); };
  }, [active, intervalMs, maxTimes, router]);
  return null;
}
