"use client";

import { useEffect, useRef } from "react";

/**
 * Signs out an unattended tab. The server enforces the same timeout on the
 * next request (proxy.ts); this covers a tab left open with no requests.
 */
export function IdleLogout({ minutes, signOut }: { minutes: number; signOut: () => Promise<void> }) {
  const last = useRef(0);
  useEffect(() => {
    last.current = Date.now();
    const bump = () => { last.current = Date.now(); };
    const events = ["mousemove", "keydown", "pointerdown", "scroll", "visibilitychange"] as const;
    for (const e of events) window.addEventListener(e, bump, { passive: true });
    const timer = window.setInterval(() => {
      if (Date.now() - last.current > minutes * 60_000) void signOut();
    }, 30_000);
    return () => {
      for (const e of events) window.removeEventListener(e, bump);
      window.clearInterval(timer);
    };
  }, [minutes, signOut]);
  return null;
}
