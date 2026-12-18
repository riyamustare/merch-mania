import type { ReactNode } from "react";

/**
 * Bordered content panel with an optional heading. Renders
 * `<section class="space-y-2 rounded-md border border-border p-4">` with an
 * `<h2 class="font-medium">` first child when `title` is given.
 */
export function Card({
  title,
  "aria-label": ariaLabel,
  children,
}: {
  title?: ReactNode;
  "aria-label"?: string;
  children?: ReactNode;
}) {
  return (
    <section aria-label={ariaLabel} className="space-y-2 rounded-md border border-border p-4">
      {title != null && <h2 className="font-medium">{title}</h2>}
      {children}
    </section>
  );
}
