import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "tests/unit/numbers*.test.ts",
      "tests/unit/values.test.ts",
      "tests/unit/settings.test.ts",
      "tests/unit/router.test.ts",
      "tests/unit/worker-group.test.ts",
      "tests/unit/benchmark-suites.test.ts",
    ],
  },
});
