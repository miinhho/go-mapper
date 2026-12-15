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

func Events(start func(), prefix string, progress func(current, total int32)) iter.Seq[string] {
  start()
  return func(yield func(string) bool) {
    progress(0, 2)
    if yield(prefix + "1") {
      progress(1, 2)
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
const stream = Events(
  () => events.push("start"),
  "event-",
  (current, total) => events.push(current + "/" + total),
);
for await (const event of stream) {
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
    events: ["start", "0/2", "event-1", "1/2", "event-2"],
    progress: ["job-1", "job-2"],
    result: "job-done",
  });
});
