"use client";

import { useState } from "react";
import { formatMoney } from "@/lib/format";

export interface DayPoint {
  day: string;
  orders: number;
  gross_cents: number;
}

/**
 * Daily gross sales, last 30 days: one series of columns from a shared
 * baseline (no legend), a tooltip on hover/focus, and the same numbers in a
 * table view for screen readers and exact values.
 */
export function SalesChart({ days, currency }: { days: DayPoint[]; currency: string }) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.gross_cents));
  const label = (d: DayPoint) =>
    `${new Date(`${d.day}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}: ${formatMoney(d.gross_cents, currency)}, ${d.orders} orders`;
  const current = active === null ? null : days[active];

  return (
    <figure className="viz-root space-y-2">
      <figcaption className="flex items-baseline justify-between text-sm">
        <span className="font-medium">Gross sales, last 30 days</span>
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {current ? label(current) : `Peak ${formatMoney(max, currency)}`}
        </span>
      </figcaption>
      <div className="relative h-40 border-b border-border" onMouseLeave={() => { setActive(null); }}>
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed" style={{ borderColor: "var(--viz-grid)" }} />
        <ol className="flex h-full items-end gap-[2px]" aria-label="Daily gross sales">
          {days.map((d, i) => (
            <li key={d.day} className="flex h-full flex-1 items-end justify-center">
              <button
                type="button"
                aria-label={label(d)}
                onMouseEnter={() => { setActive(i); }}
                onFocus={() => { setActive(i); }}
                onBlur={() => { setActive(null); }}
                className="flex h-full w-full max-w-6 items-end justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  className="block w-full max-w-6 rounded-t-[4px] transition-opacity"
                  style={{
                    height: `${Math.max(d.gross_cents > 0 ? 2 : 0, (d.gross_cents / max) * 100)}%`,
                    background: "var(--viz-series-1)",
                    opacity: active === null || active === i ? 1 : 0.45,
                  }}
                />
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{days[0]?.day}</span>
        <span>{days.at(-1)?.day}</span>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Show as table</summary>
        <table className="mt-2 w-full">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-1 font-medium">Day</th>
              <th className="py-1 text-right font-medium">Orders</th>
              <th className="py-1 text-right font-medium">Gross</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.day} className="border-t border-border">
                <td className="py-1">{d.day}</td>
                <td className="py-1 text-right tabular-nums">{d.orders}</td>
                <td className="py-1 text-right tabular-nums">{formatMoney(d.gross_cents, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
