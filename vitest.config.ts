import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    typecheck: {
      checker: "./tools/typecheck.ts",
      tsconfig: "tests/types/tsconfig.json",
      include: ["tests/types/**/*.test-d.ts"],
    },
    testTimeout: 120_000,
    fileParallelism: false,
  },
});
