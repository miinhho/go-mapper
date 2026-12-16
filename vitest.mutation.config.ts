import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    exclude: ["tests/unit/benchmark-*.test.ts", "tests/unit/ipc-report.test.ts"],
  },
});
