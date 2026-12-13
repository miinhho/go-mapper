#!/usr/bin/env node
import { parseArgs } from "node:util";
import { buildProject } from "../build/project.js";

const usage = "Usage: go-mapper build [--project tsconfig.json] [--root-dir src] [--out-dir dist]";
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "root-dir": { type: "string" },
      "out-dir": { type: "string" },
      project: { type: "string", short: "p" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
  } else if (positionals.length !== 1 || positionals[0] !== "build") {
    throw new Error(usage);
  } else {
    await buildProject({ project: values.project, rootDir: values["root-dir"], outDir: values["out-dir"] });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
