import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "server-only": new URL("./src/test/server-only-stub.ts", import.meta.url).pathname } },
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**"],
      exclude: ["src/index.ts", "src/test/**", "src/redis.ts"],
      thresholds: { lines: 90, branches: 85, functions: 90 },
    },
  },
});
