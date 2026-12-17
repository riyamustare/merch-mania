/**
 * Field-level diff of two JSON records (audit log before/after). Returns only
 * the keys that changed, sorted, with each side's value (undefined = absent).
 * Values are compared structurally, so key order in nested objects is ignored.
 */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface FieldChange {
  key: string;
  kind: "added" | "removed" | "changed";
  before: JsonValue | undefined;
  after: JsonValue | undefined;
}

function canonical(v: JsonValue | undefined): string {
  if (v === undefined) return "undefined";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  return `{${Object.keys(v)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
    .join(",")}}`;
}

const asRecord = (v: unknown): Record<string, JsonValue> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, JsonValue>) : {};

export function jsonDiff(before: unknown, after: unknown, opts: { ignore?: readonly string[] } = {}): FieldChange[] {
  const b = asRecord(before);
  const a = asRecord(after);
  const ignore = new Set(opts.ignore ?? []);
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !ignore.has(k)).sort();
  const changes: FieldChange[] = [];
  for (const key of keys) {
    const inB = Object.hasOwn(b, key);
    const inA = Object.hasOwn(a, key);
    if (inB && inA && canonical(b[key]) === canonical(a[key])) continue;
    changes.push({ key, kind: !inB ? "added" : !inA ? "removed" : "changed", before: inB ? b[key] : undefined, after: inA ? a[key] : undefined });
  }
  return changes;
}
