import { MAILPIT_URL } from "./env";

interface Summary { ID: string; To: { Address: string }[]; Subject: string; Created: string }

/** Polls Mailpit (local SMTP sink) for the newest email to `to`, optionally after `since`. */
export async function waitForEmail(to: string, opts: { subject?: RegExp; since?: Date; timeoutMs?: number } = {}) {
  const deadline = Date.now() + (opts.timeoutMs ?? 15_000);
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
    const { messages } = (await res.json()) as { messages: Summary[] };
    const match = messages.find(
      (m) => (!opts.subject || opts.subject.test(m.Subject)) && (!opts.since || new Date(m.Created) >= opts.since),
    );
    if (match) {
      const full = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${match.ID}`)).json()) as { HTML: string; Text: string; Subject: string };
      return full;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`No email to ${to} within timeout`);
}

export function firstLink(html: string, contains: string): string {
  const m = [...html.matchAll(/href="([^"]+)"/g)].map((x) => x[1]?.replaceAll("&amp;", "&") ?? "").find((h) => h.includes(contains));
  if (!m) throw new Error(`No link containing ${contains}`);
  return m;
}
