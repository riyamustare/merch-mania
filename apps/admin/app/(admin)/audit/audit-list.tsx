"use client";

import { jsonDiff } from "@ecom/core";
import { Button } from "@ecom/ui";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { DataTable, type Column } from "@/components/data-table";
import { ListFilters } from "@/components/list-filters";
import { formatDateTime, humanize } from "@/lib/format";

interface AuditRow {
  id: string;
  created_at: string;
  actor_id: string | null;
  actor_email: string | null;
  actor_role: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  user_agent: string | null;
  request_id: string | null;
}

// Entity names as written by private.write_audit (singular) and the row trigger (table names).
const ENTITY_TYPES = [
  "order", "refunds", "returns", "profile", "profiles", "customer_internal", "customer_groups", "account_delivery_settings",
  "group_delivery_settings", "products", "product_variants", "categories", "inventory_level", "inventory_locations",
  "discounts", "delivery_methods", "delivery_zones", "pickup_locations", "staff_members", "staff_roles", "role_permissions",
  "store_settings", "auth_settings", "feature_flags", "content_blocks", "notification_templates",
];
const NOISE = ["updated_at", "search_vector"] as const;

const show = (v: unknown) => (v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v, null, 1));

function DiffView({ row, timezone, onClose }: { row: AuditRow; timezone: string; onClose: () => void }) {
  const changes = jsonDiff(row.before, row.after, { ignore: NOISE });
  return (
    <section className="space-y-3 rounded-md border border-border p-4" aria-label="Change details" data-testid="audit-diff">
      <div className="flex items-start justify-between gap-2">
        <div className="text-sm">
          <p className="font-medium">{row.action} · {humanize(row.entity_type)} <span className="font-mono text-xs">{row.entity_id}</span></p>
          <p className="text-muted-foreground">
            {formatDateTime(row.created_at, timezone)} by {row.actor_email ?? "system"}{row.actor_role ? ` (${row.actor_role})` : ""}
            {row.ip ? ` · ${row.ip}` : ""}{row.request_id ? ` · request ${row.request_id}` : ""}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
      </div>
      {changes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No field changes recorded.</p>
      ) : (
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="w-48 py-1 font-medium">Field</th>
              <th className="py-1 font-medium">Before</th>
              <th className="py-1 font-medium">After</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((c) => (
              <tr key={c.key} className="border-t border-border align-top">
                <td className="py-1 font-mono text-xs">{c.key}</td>
                <td className="py-1"><pre className="whitespace-pre-wrap break-words rounded bg-red-50 px-1 font-mono text-xs text-red-900">{show(c.before)}</pre></td>
                <td className="py-1"><pre className="whitespace-pre-wrap break-words rounded bg-green-50 px-1 font-mono text-xs text-green-900">{show(c.after)}</pre></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function AuditList({ actors, timezone }: { actors: { id: string; email: string; role: string }[]; timezone: string }) {
  const sp = useSearchParams();
  const params = useMemo(() => new URLSearchParams(sp), [sp]);
  const [selected, setSelected] = useState<AuditRow | null>(null);
  const columns = useMemo<Column<AuditRow>[]>(
    () => [
      { id: "when", header: "When", cell: (r) => <span className="whitespace-nowrap">{formatDateTime(r.created_at, timezone)}</span> },
      { id: "actor", header: "Who", cell: (r) => <span className="block max-w-48 truncate">{r.actor_email ?? "system"}</span> },
      { id: "action", header: "Action", cell: (r) => <span className="font-mono text-xs">{r.action}</span> },
      { id: "entity", header: "Record", cell: (r) => <span className="block max-w-64 truncate">{humanize(r.entity_type)} <span className="font-mono text-xs text-muted-foreground">{r.entity_id}</span></span> },
      {
        id: "view",
        header: "",
        cell: (r) => (
          <Button size="sm" variant="ghost" onClick={() => { setSelected(r); }} aria-label={`Show changes for ${r.action}`}>
            Changes
          </Button>
        ),
      },
    ],
    [timezone],
  );
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Audit log</h1>
      <ListFilters
        fields={[
          { name: "actor_id", label: "Who", type: "select", options: actors.map((a) => ({ value: a.id, label: `${a.email} (${a.role})` })) },
          { name: "entity_type", label: "Record type", type: "select", options: ENTITY_TYPES.map((t) => ({ value: t, label: humanize(t) })) },
          { name: "entity_id", label: "Record id", placeholder: "uuid" },
          { name: "action", label: "Action", placeholder: "e.g. update, refund.create" },
          { name: "from", label: "From", type: "date" },
          { name: "to", label: "To", type: "date" },
        ]}
      />
      {selected && <DiffView row={selected} timezone={timezone} onClose={() => { setSelected(null); }} />}
      <DataTable<AuditRow>
        testId="audit-table"
        queryKey={["audit", params.toString()]}
        url="/api/audit"
        params={params}
        columns={columns}
        getRowId={(r) => r.id}
        emptyText="No audit entries match."
      />
    </div>
  );
}
