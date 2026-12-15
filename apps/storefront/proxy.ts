import { createServerClient } from "@ecom/db/server";
import { checkRateLimit, clientIp, requestId } from "@ecom/server";
import { listingKey, rawParams } from "@ecom/validation";
import { NextResponse, type NextRequest } from "next/server";

const AUTH_COOKIE = "sb-store-auth-token";
const PROTECTED = ["/account"];
const CATEGORY_PATH = /^\/c\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;

/**
 * Filtered category views and search results are cached pages keyed by the
 * canonical query string: /c/<slug>?size=M&brand=Acme is served by
 * /c/<slug>/f/<brand=Acme&size=M>, /search?q=… by /search/r/<q=…>. The public
 * URL doesn't change. Every spelling of a query shares one cache entry, and
 * URLs whose params are all junk or tracking (utm_*) get the default page.
 */
function listingRewrite(request: NextRequest): URL | null {
  const { pathname, searchParams } = request.nextUrl;
  if (searchParams.size === 0) return null;
  let target: string | null = null;
  const category = CATEGORY_PATH.exec(pathname)?.[1];
  if (category) {
    const key = listingKey(rawParams(searchParams), { categorySlug: category });
    if (key) target = `${pathname}/f/${encodeURIComponent(key)}`;
  } else if (pathname === "/search") {
    const key = listingKey(rawParams(searchParams));
    // A search key always carries q; filters without a query show the prompt.
    if (key?.startsWith("q=")) target = `/search/r/${encodeURIComponent(key)}`;
  }
  if (!target) return null;
  const url = request.nextUrl.clone();
  url.pathname = target;
  url.search = "";
  return url;
}

/**
 * Search results are cached, so the per-shopper limit is applied here, before
 * the cache (a CDN in front serves repeats without reaching us at all).
 */
async function searchLimited(request: NextRequest, rewrite: URL | null): Promise<NextResponse | null> {
  if (!rewrite?.pathname.startsWith("/search/r/")) return null;
  const rl = await checkRateLimit("catalog.search", { ip: clientIp(request.headers) });
  if (rl.ok) return null;
  return new NextResponse("<!doctype html><title>Slow down</title><p>You're searching very quickly. Please wait a moment and try again.</p>", {
    status: 429,
    headers: { "content-type": "text/html; charset=utf-8", "retry-after": String(rl.retryAfterSeconds), "cache-control": "no-store" },
  });
}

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

  const rewrite = listingRewrite(request);
  const limited = await searchLimited(request, rewrite);
  if (limited) return withRequestId(limited, rid);
  const pass = () =>
    rewrite ? NextResponse.rewrite(rewrite, { request: { headers: forward } }) : NextResponse.next({ request: { headers: forward } });

  if (!hasSession) {
    if (isProtected) return redirectToLogin(request);
    return withRequestId(pass(), rid);
  }

  let response = pass();
  const supabase = createServerClient(
    {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet) => {
        for (const { name, value } of toSet) request.cookies.set(name, value);
        response = pass();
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
