"use client";

import { useSyncExternalStore } from "react";

const EVENT = "cart:updated";

function readCount(): number {
  const m = /(?:^|;\s*)cart_count=(\d+)/.exec(document.cookie);
  return m?.[1] ? Number(m[1]) : 0;
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("focus", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("focus", onChange);
  };
}

/** Header badge count from the `cart_count` cookie, so pages stay cacheable. */
export function useCartCount(): number {
  return useSyncExternalStore(subscribe, readCount, () => 0);
}

/** Call after any cart mutation (the route already updated the cookie). */
export function notifyCartChanged() {
  window.dispatchEvent(new Event(EVENT));
}
