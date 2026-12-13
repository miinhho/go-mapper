import { defineConfig, mergeConfig } from "vitest/config";
import config from "./vitest.config.js";

export default mergeConfig(
  config,
  defineConfig({
    test: {
      globalSetup: ["./tests/support/installed-consumer.ts"],
    },
  }),
);
