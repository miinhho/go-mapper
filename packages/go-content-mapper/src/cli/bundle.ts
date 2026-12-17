#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildApp } from "../bundle/bundle.js";

const usage = "Usage: go-content-mapper build <entry.ts> [--project <tsconfig>] [--out-dir <directory>]";
try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "out-dir": { type: "string", default: "dist" },
      project: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
  } else if (positionals[0] === "build" && positionals.length === 2) {
    const output = await buildApp(positionals[1], resolve(values["out-dir"]), values.project);
    console.log(output);
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
