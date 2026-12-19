import { defineConfig } from "vitest/config";

// npm and Go need a writable home in the macOS sandbox.
if (process.platform === "darwin" && process.env.TEST_TMPDIR) {
  process.env.HOME = process.env.TEST_TMPDIR;
}

export default defineConfig({
  test: {
    include: process.env.GO_MAPPER_TEST_FILES?.split(",") ?? [
      "tests/**/*.test.ts",
      "bench/tests/**/*.test.ts",
    ],
    typecheck: {
      checker: "./tools/typecheck.ts",
      tsconfig: "tests/core/types/tsconfig.json",
      include: ["tests/core/types/**/*.test-d.ts"],
    },
    testTimeout: 120_000,
    fileParallelism: false,
  },
});
