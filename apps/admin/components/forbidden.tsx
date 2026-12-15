import { Alert } from "@ecom/ui";

export function Forbidden({ permission }: { permission: string }) {
  return (
    <div className="space-y-2">
      <h1 className="text-xl font-semibold">Access denied</h1>
      <Alert tone="error">
        You don't have permission to view this page (requires <code>{permission}</code>). Ask an owner if you need access.
      </Alert>
    </div>
  );
}
