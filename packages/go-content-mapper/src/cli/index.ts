#!/usr/bin/env node
import { parseArgs } from "node:util";
import { buildProject } from "./build-project.js";

const usage = "Usage: go-mapper build [--project tsconfig.json]";
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { project: { type: "string", short: "p" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) console.log(usage);
  else if (positionals.length !== 1 || positionals[0] !== "build") throw new Error(usage);
  else await buildProject(values.project);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
