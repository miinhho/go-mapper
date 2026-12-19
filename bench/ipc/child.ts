import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { invokeWorker, type WorkerClient } from "../../packages/go-content-mapper/dist/runtime/client.js";
import { workerAssets } from "../../packages/go-content-mapper/dist/runtime/worker-assets.js";
import { startWorker } from "../../packages/go-content-mapper/dist/runtime/worker-process.js";

// Fresh Node and peer processes keep the clocks, warmup and trace files independent.
const [binary, directory, method, input, output, count] = process.argv.slice(2);
const body = Buffer.from(input, "hex");
const expected = Buffer.from(output, "hex");
const now = () => process.hrtime.bigint();
const rows: bigint[][] = [];
let submitted = 0n;
let returned = 0n;
let resumed = 0n;
const session = await startWorker<WorkerClient>(
  workerAssets(binary),
  (client) => async (_name, _args, signal) => {
    submitted = now();
    const pending = client.send(Number(method), body);
    returned = now();
    const cancel = () => client.cancel(pending);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const result = await pending;
      resumed = now();
      assert.equal(result.code, 0);
      return result.data;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  },
  () => {},
);
try {
  // Flush native timestamps with an extra call after all measured samples.
  for (let i = 0; i <= Number(count); i++) {
    const start = now();
    const result = await invokeWorker(session, "replay", {});
    const end = now();
    assert.deepEqual(result, expected);
    if (i < Number(count)) {
      rows.push([start, submitted, returned, resumed, end]);
    }
  }
} finally {
  await session.stop();
}
writeFileSync(join(directory, "node.txt"), rows.map((row) => row.join(" ")).join("\n"));
