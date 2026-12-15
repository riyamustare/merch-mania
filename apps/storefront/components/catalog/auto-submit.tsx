"use client";

import { useEffect, useRef } from "react";

/**
 * Progressive enhancement for the filter form: submit as soon as a checkbox or
 * the sort changes (price fields still wait for Enter / Apply). The form keeps
 * working as a plain GET form without JavaScript.
 */
export function AutoSubmit() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const onChange = (e: Event) => {
      const t = e.target;
      if (t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && t.type === "checkbox")) form.requestSubmit();
    };
    form.addEventListener("change", onChange);
    return () => { form.removeEventListener("change", onChange); };
  }, []);
  return <span ref={ref} hidden />;
}
