import type { Permission } from "@ecom/core";
import Link from "next/link";
import type { ReactNode } from "react";
import { staffSignOut } from "@/app/actions/auth";
import { IdleLogout } from "@/components/idle-logout";
import { QueryProvider } from "@/components/query-provider";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";

// Navigation is filtered by permission. Hiding links is cosmetic: every page
// and action checks permissions on the server, and RLS checks again.
const NAV: { href: string; label: string; permission?: Permission }[] = [
  { href: "/", label: "Dashboard" },
  { href: "/orders", label: "Orders", permission: "orders.read" },
  { href: "/customers", label: "Customers", permission: "customers.read" },
  { href: "/catalog", label: "Products", permission: "catalog.read" },
  { href: "/catalog/categories", label: "Categories", permission: "catalog.read" },
  { href: "/inventory", label: "Inventory", permission: "inventory.read" },
  { href: "/audit", label: "Audit log", permission: "audit.read" },
  { href: "/settings/auth", label: "Authentication", permission: "settings.auth" },
  { href: "/settings/payments", label: "Payments", permission: "settings.payments" },
];

async function idleSignOut() {
  "use server";
  await staffSignOut("idle");
}

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const staff = await requireStaff();
  const { storeName, adminIdleTimeoutMinutes } = await getStoreSettings();
  const items = NAV.filter((i) => !i.permission || can(staff, i.permission));

  return (
    <div className="grid min-h-dvh grid-cols-[14rem_minmax(0,1fr)] print:block">
      <aside className="border-r border-border p-4 print:hidden">
        <p className="mb-6 font-semibold">{storeName} · Admin</p>
        <nav aria-label="Admin">
          <ul className="space-y-1 text-sm">
            {items.map((i) => (
              <li key={i.href}>
                <Link href={i.href} className="block rounded px-2 py-1.5 hover:bg-muted">{i.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
      </aside>
      <div>
        <header className="flex items-center justify-end gap-4 border-b border-border px-6 py-3 text-sm print:hidden">
          <span data-testid="staff-identity">{staff.email} · {staff.role}</span>
          <form action={async () => { "use server"; await staffSignOut(); }}>
            <button type="submit" className="underline">Sign out</button>
          </form>
        </header>
        <main className="p-6">
          <QueryProvider>{children}</QueryProvider>
        </main>
      </div>
      <IdleLogout minutes={adminIdleTimeoutMinutes} signOut={idleSignOut} />
    </div>
  );
}
