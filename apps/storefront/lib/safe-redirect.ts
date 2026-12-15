/** Only same-origin relative paths: blocks open redirects like `//evil.com` or `https://…`. */
export function safeNext(raw: unknown, fallback = "/account"): string {
  if (typeof raw !== "string") return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  return raw;
}
