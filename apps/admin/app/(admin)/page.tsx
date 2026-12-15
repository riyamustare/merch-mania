import { requireStaff } from "@/lib/staff";

// Phase 5 replaces this with the materialized-view dashboard.
export default async function Dashboard() {
  const staff = await requireStaff();
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Dashboard</h1>
      <p className="text-sm text-muted-foreground">Signed in as {staff.role}. Your permissions:</p>
      <ul className="flex flex-wrap gap-2 text-xs" data-testid="permissions">
        {[...staff.permissions].sort().map((p) => (
          <li key={p} className="rounded bg-muted px-2 py-1">{p}</li>
        ))}
      </ul>
    </div>
  );
}
