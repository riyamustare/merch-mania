"use client";

import Script from "next/script";
import { useEffect, useId, useRef, useState } from "react";

declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, opts: Record<string, unknown>) => string; reset: (id?: string) => void };
  }
}

/**
 * Cloudflare Turnstile. Renders only when NEXT_PUBLIC_TURNSTILE_SITE_KEY is set;
 * the token travels as `captchaToken` and Supabase Auth verifies it (CAPTCHA
 * must be enabled with the matching secret in the project's Auth settings).
 */
export function Captcha({ siteKey }: { siteKey: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [token, setToken] = useState("");
  const [ready, setReady] = useState(false);
  const id = useId();

  useEffect(() => {
    if (!siteKey || !ready || !ref.current || !window.turnstile) return;
    window.turnstile.render(ref.current, {
      sitekey: siteKey,
      callback: (t: string) => { setToken(t); },
      "expired-callback": () => { setToken(""); },
    });
  }, [siteKey, ready]);

  if (!siteKey) return null;
  return (
    <>
      <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" onReady={() => { setReady(true); }} />
      <div ref={ref} id={id} />
      <input type="hidden" name="captchaToken" value={token} />
    </>
  );
}
