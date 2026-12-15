import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: { provider: "v8", include: ["src/**"], exclude: ["src/index.ts"], thresholds: { lines: 90, branches: 90, functions: 90 } },
  },
});
