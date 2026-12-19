/** Display helpers shared by server and client components. */
export function formatMoney(cents: number | null | undefined, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format((cents ?? 0) / 100);
}

export function formatDateTime(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", ...(timeZone ? { timeZone } : {}) }).format(new Date(iso));
}

export function formatDate(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", ...(timeZone ? { timeZone } : {}) }).format(new Date(iso));
}

export function humanize(value: string | null | undefined): string {
  if (!value) return "—";
  const s = value.replace(/[_.]/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const TONES: Record<string, string> = {
  pending: "bg-amber-100 text-amber-900",
  authorized: "bg-amber-100 text-amber-900",
  confirmed: "bg-sky-100 text-sky-900",
  processing: "bg-sky-100 text-sky-900",
  packed: "bg-sky-100 text-sky-900",
  shipped: "bg-indigo-100 text-indigo-900",
  ready_for_pickup: "bg-indigo-100 text-indigo-900",
  completed: "bg-green-100 text-green-900",
  delivered: "bg-green-100 text-green-900",
  picked_up: "bg-green-100 text-green-900",
  paid: "bg-green-100 text-green-900",
  succeeded: "bg-green-100 text-green-900",
  active: "bg-green-100 text-green-900",
  cancelled: "bg-muted text-muted-foreground",
  voided: "bg-muted text-muted-foreground",
  archived: "bg-muted text-muted-foreground",
  draft: "bg-muted text-muted-foreground",
  failed: "bg-red-100 text-red-900",
  blocked: "bg-red-100 text-red-900",
  refunded: "bg-purple-100 text-purple-900",
  partially_refunded: "bg-purple-100 text-purple-900",
  returned: "bg-purple-100 text-purple-900",
};

export function badgeClass(value: string | null | undefined): string {
  return `inline-block rounded px-1.5 py-0.5 text-xs font-medium ${TONES[value ?? ""] ?? "bg-muted text-foreground"}`;
}

/** Public URL of a product image (storage path in the product-images bucket, or an absolute URL). */
export function productImageUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^https?:\/\//.test(path)) return path;
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  return `${base}/storage/v1/object/public/product-images/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** How staff see an order's payment method: the gateway matters for refunds and reconciliation. */
export function paymentMethodLabel(provider: string | null | undefined, short = false): string {
  if (provider === "cod") return short ? "COD" : "Cash on delivery";
  if (provider === "razorpay") return "Razorpay";
  if (provider === "stripe") return short ? "Stripe" : "Card (Stripe)";
  return humanize(provider);
}
