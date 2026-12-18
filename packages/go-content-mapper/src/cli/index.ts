#!/usr/bin/env node
import { parseArgs } from "node:util";

const usage = "Usage: go-mapper build [--project tsconfig.json] [--root-dir src] [--out-dir dist] or go-mapper next build [--project tsconfig.json]";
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
  } else if (positionals.length === 2 && positionals[0] === "next" && positionals[1] === "build") {
    const { buildNext } = await import("../adapters/next/build.js");
    await buildNext(values.project);
  } else if (positionals.length !== 1 || positionals[0] !== "build") {
    throw new Error(usage);
  } else {
    const { buildProject } = await import("../build/project.js");
    await buildProject({ project: values.project, rootDir: values["root-dir"], outDir: values["out-dir"] });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
