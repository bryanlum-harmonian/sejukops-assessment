import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts"],
    // Database-backed files create and complete real orders; give them room on a slow machine.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Prints one visible notice when the database-backed files are going to be skipped.
    globalSetup: ["./tests/global-setup.ts"],
    coverage: {
      provider: "v8",
      include: ["lib/domain/**", "lib/validation/**"],
    },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
    },
  },
});