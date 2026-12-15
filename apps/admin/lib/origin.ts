import "server-only";
import { headers } from "next/headers";

/**
 * Public origin of the admin app. Prefer ADMIN_URL: request.url in a route
 * handler can report a different host than the browser used (localhost vs
 * 127.0.0.1), and a redirect there would drop the session cookie.
 */
export async function adminOrigin(): Promise<string> {
  if (process.env.ADMIN_URL) return process.env.ADMIN_URL.replace(/\/$/, "");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3001";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}
