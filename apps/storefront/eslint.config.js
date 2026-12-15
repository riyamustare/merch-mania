import next from "@ecom/config/eslint/next";

export default [
  ...next,
  {
    rules: {
      // The storefront must never hold the service-role key: RLS must always apply.
      "no-restricted-imports": ["error", {
        paths: [{ name: "@ecom/db/service", message: "Service-role client is admin/edge-only. Use @ecom/db/server." }],
      }],
    },
  },
];
