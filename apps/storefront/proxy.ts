import { createServerClient } from "@ecom/db/server";
import { requestId } from "@ecom/server";
import { NextResponse, type NextRequest } from "next/server";

const AUTH_COOKIE = "sb-store-auth-token";
const PROTECTED = ["/account"];

/**
 * Refreshes the shopper's Supabase session cookie and guards account pages.
 * Fast path: visitors without a session cookie (most catalogue traffic) skip
 * Supabase entirely, so cached pages stay cheap.
 */
export async function proxy(request: NextRequest) {
  const rid = requestId(request.headers);
  const forward = new Headers(request.headers);
  forward.set("x-request-id", rid);

  const isProtected = PROTECTED.some((p) => request.nextUrl.pathname === p || request.nextUrl.pathname.startsWith(`${p}/`));
  const hasSession = request.cookies.getAll().some((c) => c.name.startsWith(AUTH_COOKIE));

  if (!hasSession) {
    if (isProtected) return redirectToLogin(request);
    return withRequestId(NextResponse.next({ request: { headers: forward } }), rid);
  }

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
    { cookieName: AUTH_COOKIE, requestId: rid },
  );

  // Verifies the JWT (and refreshes it when expired). Don't put code between
  // client creation and this call: it's what keeps the session alive.
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims && isProtected) return redirectToLogin(request);

  return withRequestId(response, rid);
}

function redirectToLogin(request: NextRequest) {
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = `?next=${encodeURIComponent(request.nextUrl.pathname + request.nextUrl.search)}`;
  return NextResponse.redirect(url);
}

function withRequestId(res: NextResponse, rid: string) {
  res.headers.set("x-request-id", rid);
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.(?:png|jpg|jpeg|gif|webp|avif|svg|ico)$).*)"],
};
