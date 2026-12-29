import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Tests that run Git and the CLI repeatedly can exceed five seconds on CI.
    testTimeout: 15_000,
    setupFiles: ["tests/setup/git-config-isolation.ts"],
  },
});
