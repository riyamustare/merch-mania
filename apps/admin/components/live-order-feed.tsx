"use client";

import { createBrowserClient } from "@ecom/db/browser";
import { useEffect, useState } from "react";
import { ADMIN_AUTH_COOKIE } from "@/lib/constants";
import { REALTIME_SUBSCRIBE_STATES } from "@supabase/supabase-js";

/**
 * Live new-order feed (Supabase Realtime, admin only). The subscription runs
 * with the staff member's JWT, so RLS decides what arrives: orders.read sees
 * every order. The token is re-read from the (server-refreshed) session cookie
 * every few minutes so the socket never outlives its token.
 */
export function LiveOrderFeed({ onShow }: { onShow: () => void }) {
  const [count, setCount] = useState(0);
  const [live, setLive] = useState(false);

  useEffect(() => {
    const supabase = createBrowserClient({ cookieName: ADMIN_AUTH_COOKIE, autoRefreshToken: false });
    let cancelled = false;
    const syncToken = async () => {
      const { data } = await supabase.auth.getSession();
      if (data.session && !cancelled) await supabase.realtime.setAuth(data.session.access_token);
    };
    const channel = supabase.channel("admin-new-orders");
    void syncToken().then(() => {
      if (cancelled) return;
      channel
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "orders" }, () => { setCount((c) => c + 1); })
        .subscribe((status) => { setLive(status === REALTIME_SUBSCRIBE_STATES.SUBSCRIBED); });
    });
    const timer = setInterval(() => void syncToken(), 4 * 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      void supabase.removeChannel(channel);
    };
  }, []);

  return (
    <div className="flex items-center gap-2 text-sm" aria-live="polite">
      <span
        className={`inline-block size-2 rounded-full ${live ? "bg-green-600" : "bg-muted-foreground"}`}
        title={live ? "Live: new orders appear here" : "Connecting…"}
      />
      {count > 0 ? (
        <button
          type="button"
          data-testid="new-orders"
          className="rounded-md border border-border px-2 py-1 hover:bg-muted"
          onClick={() => {
            setCount(0);
            onShow();
          }}
        >
          {count} new order{count === 1 ? "" : "s"} · show
        </button>
      ) : (
        <span className="text-muted-foreground">{live ? "Live" : "Connecting…"}</span>
      )}
    </div>
  );
}
