import { createServerClient } from "@ecom/db/server";
import { requestId } from "@ecom/server";
import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_AUTH_COOKIE, LAST_SEEN_COOKIE, PUBLIC_PATHS } from "@/lib/constants";
import { getStoreSettings } from "@/lib/store-settings";

/**
 * Admin gate, on every request:
 *   1. refresh the Supabase session,
 *   2. enforce the idle timeout (configurable in store settings, default 30 min),
 *   3. require a staff session at aal2 (TOTP) everywhere except /login*.
 * Pages and actions re-check with requireStaff()/requirePermission(), and RLS
 * checks again in Postgres.
 */
export async function proxy(request: NextRequest) {
  const rid = requestId(request.headers);
  const forward = new Headers(request.headers);
  forward.set("x-request-id", rid);
  const path = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

  let response = NextResponse.next({ request: { headers: forward } });
  const supabase = createServerClient(
    {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet) => {
        for (const { name, value } of toSet) request.cookies.set(name, value);
        response = NextResponse.next({ request: { headers: forward } });
        for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
      },
    },
    { cookieName: ADMIN_AUTH_COOKIE, requestId: rid },
  );
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;

  const finish = (res: NextResponse) => {
    res.headers.set("x-request-id", rid);
    res.headers.set("cache-control", "private, no-store");
    return res;
  };
  const redirectTo = (to: string, extra?: Record<string, string>) => {
    const url = request.nextUrl.clone();
    url.pathname = to;
    url.search = "";
    for (const [k, v] of Object.entries(extra ?? {})) url.searchParams.set(k, v);
    const res = NextResponse.redirect(url);
    for (const c of response.cookies.getAll()) res.cookies.set(c);
    return finish(res);
  };

  if (claims) {
    const { adminIdleTimeoutMinutes } = await getStoreSettings();
    const lastSeen = Number(request.cookies.get(LAST_SEEN_COOKIE)?.value ?? 0);
    const idle = lastSeen > 0 && Date.now() - lastSeen > adminIdleTimeoutMinutes * 60_000;
    if (idle) {
      await supabase.auth.signOut({ scope: "local" });
      const res = redirectTo("/login", { reason: "idle" });
      res.cookies.delete(LAST_SEEN_COOKIE);
      return res;
    }
    response.cookies.set(LAST_SEEN_COOKIE, String(Date.now()), {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/",
    });
  }

  if (isPublic) return finish(response);

  // API callers (list fetches) get a status, not an HTML login page.
  if (path.startsWith("/api/") && (!claims || typeof claims.staff_role !== "string" || claims.aal !== "aal2")) {
    const res = NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    for (const c of response.cookies.getAll()) res.cookies.set(c);
    return finish(res);
  }
  if (!claims) return redirectTo("/login");
  if (typeof claims.staff_role !== "string") return redirectTo("/login", { error: "not_staff" });
  if (claims.aal !== "aal2") return redirectTo("/login/mfa");
  return finish(response);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico)$).*)"],
};
