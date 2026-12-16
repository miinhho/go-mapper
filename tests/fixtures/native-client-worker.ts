import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import type { NativeClient } from "../../packages/go-content-mapper/src/platform/binding.js";

if (!parentPort) {
  throw new Error("Expected a worker thread");
}

const port = parentPort;
const client: NativeClient = createRequire(import.meta.url)(workerData.addon).open(randomUUID(), 32);

// Preserve the client until thread teardown, even when the listener is idle.
Object.assign(globalThis, { client });

switch (workerData.scenario) {
  case "idle":
    client.onOperation(() => {});
    break;

  case "listening":
    client.onOperation(() => {});
    client.keepAlive(true);
    setTimeout(() => {
      port.postMessage("alive");
      client.keepAlive(false);
    }, 20).unref();
    break;

  case "queued":
    for (let method = 0; method < workerData.capacity; method++) {
      client.send(method, Buffer.of(1)).catch(() => {});
    }
    port.postMessage("queued");
    // Prevent the event loop from processing completions before termination.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    break;

  default:
    throw new Error("Unexpected worker scenario");
}
