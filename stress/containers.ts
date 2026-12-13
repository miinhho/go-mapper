import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { analyzeRevision } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../packages/go-content-mapper/dist/compiler/worker-build.js";
import { runtime, runInRuntime } from "../tests/containers/runtime.ts";

const revision = analyzeRevision(fileURLToPath(new URL("./fixture/probe.go", import.meta.url)));
const { rules, schema, signatures } = revision.module;
const artifact = await buildWorker(revision);
try {
  for (const size of [64, 256]) {
    const image = runtime(size)
      .withCopyFilesToContainer([
        {
          source: realpathSync(fileURLToPath(new URL("./shm.ts", import.meta.url))),
          target: "/app/stress/shm.ts",
        },
        { source: artifact.binary, target: "/app/worker", mode: 0o755 },
      ])
      .withCopyContentToContainer([
        { content: JSON.stringify({ rules, schema, signatures }), target: "/app/module.json" },
      ]);
    // Keep the probe's workspace-relative runtime import against the installed package.
    console.log(
      await runInRuntime(image, [
        "sh",
        "-ec",
        "ln -s node_modules packages && exec node stress/shm.ts " + size,
      ]),
    );
  }
} finally {
  await artifact.remove();
}
