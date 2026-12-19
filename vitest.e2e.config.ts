import { defineConfig, mergeConfig } from "vitest/config";
import config from "./vitest.config.js";

export default mergeConfig(
  config,
  defineConfig({
    test: {
      exclude: ["tests/**/unit/**", "tests/release/**", "bench/tests/**"],
      fileParallelism: true,
      maxWorkers: 2,
      globalSetup: ["./tests/support/installed-consumer.ts"],
    },
  }),
);
