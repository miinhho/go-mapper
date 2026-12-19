import { defineConfig } from "vitest/config";
import config from "./vitest.config.js";

export default defineConfig({
  test: {
    ...config.test,
    include: ["tests/**/unit/**/*.test.ts", "bench/tests/**/*.test.ts"],
  },
});
