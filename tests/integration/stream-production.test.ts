import { build } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";

test.each(["prebuilt", "esbuild"])("%s preserves iterator and progress bindings", async (mode) => {
  const project = await consumer();
  await project.put(
    "src/api.go",
    `package api

import "iter"

func Events(prefix string) iter.Seq[string] {
  return func(yield func(string) bool) {
    if yield(prefix + "1") {
      yield(prefix + "2")
    }
  }
}

func Process(prefix string, progress func(string)) string {
  progress(prefix + "1")
  progress(prefix + "2")
  return prefix + "done"
}
`,
  );
  await project.put(
    "src/main.ts",
    `import { Events, Process } from "./api.go";

const events: string[] = [];
for await (const event of Events("event-")) {
  events.push(event);
}
const progress: string[] = [];
const result = await Process("job-", (step) => { progress.push(step); });
console.log(JSON.stringify({ events, progress, result }));
`,
  );

  if (mode === "prebuilt") {
    project.tsc();
    project.build();
  } else {
    await build({
      absWorkingDir: project.directory,
      entryPoints: ["src/main.ts"],
      platform: "node",
      format: "esm",
      bundle: true,
      outdir: "dist",
      plugins: [goModulePlugin()],
    });
  }
  const args = mode === "prebuilt" ? ["--import", "go-content-mapper/prebuilt"] : [];
  expect(JSON.parse(project.run([...args, "dist/main.js"]))).toEqual({
    events: ["event-1", "event-2"],
    progress: ["job-1", "job-2"],
    result: "job-done",
  });
});
