import { once } from "node:events";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { analyzeRevision } from "../../../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../../../packages/go-content-mapper/dist/compiler/worker-build.js";
import { openClient, type NativeClient } from "../../../packages/go-content-mapper/dist/platform/binding.js";
import { nativeDirectory } from "../../../packages/go-content-mapper/dist/platform/platform.js";
import { invokeWorker, protobufClient } from "../../../packages/go-content-mapper/dist/runtime/client.js";
import * as control from "../../../packages/go-content-mapper/dist/runtime/worker-control.js";
import { workerAssets } from "../../../packages/go-content-mapper/dist/runtime/worker-assets.js";
import { startWorker } from "../../../packages/go-content-mapper/dist/runtime/worker-process.js";
import { describe, expect, test, vi } from "vitest";
import { goProject, waitUntil } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

test("panic and Goexit reject only their own call without replaying or restarting", async () => {
  const { directory, put } = await goProject();
  await put(
    "panic.go",
    `package fixture

import (
  "runtime"
  "sync/atomic"
)

var attempts atomic.Int32

func Fail() {
  attempts.Add(1)
  panic("fixture panic")
}

func Exit() {
  attempts.Add(1)
  runtime.Goexit()
}

func Attempts() int32 { return attempts.Load() }
`,
  );
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { PID } from "./api.go";
import { Attempts, Exit, Fail } from "./panic.go";

const pid = await PID();
await Promise.all([
  assert.rejects(Fail(), { message: "Go function panicked" }),
  assert.rejects(Exit(), { message: "Go function exited" }),
]);
assert.equal(await PID(), pid);
assert.equal(await Attempts(), 2);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

describe("reply ownership", () => {
  test("a large byte slice, its response and concurrent small replies have independent lifetimes", async () => {
    const { directory, put } = await goProject();
    await put(
      "bytes.go",
      `package fixture

func RoundTrip(value []byte) []byte { return value }
func Inspect(value []byte, report func(int32)) { report(int32(len(value))) }
`,
    );
    await put(
      "entry.ts",
      `import assert from "node:assert/strict";
import { Inspect, RoundTrip } from "./bytes.go";
import { Crash, PID } from "./api.go";

const first = await PID();
// Once submitted, a large argument no longer occupies the queued input budget.
await Inspect(new Uint8Array((16 << 20) + 1), async size => {
  assert.equal(size, (16 << 20) + 1);
  assert.equal(await PID(), first);
});
const bytes = new Uint8Array(2 * 1024 * 1024 + 1).fill(37);
const expected = bytes.slice();
const pending = RoundTrip(bytes);
bytes.fill(0);
const [large, small] = await Promise.all([pending, RoundTrip(Uint8Array.of(1, 2, 3))]);
assert.deepEqual(large, expected);
assert.deepEqual(small, Uint8Array.of(1, 2, 3));
const burst = Array.from({ length: 64 }, (_, i) => Uint8Array.of(i, 255 - i));
const replies = await Promise.all(burst.map(value => RoundTrip(value)));
assert.deepEqual(replies, burst);
assert.deepEqual(await RoundTrip(new Uint8Array()), new Uint8Array());
await assert.rejects(Crash());
assert.notEqual(await PID(), first);
assert.deepEqual(await RoundTrip(bytes), bytes);
assert.deepEqual(replies, burst);
assert.deepEqual(large, expected);
`,
    );
    const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], { cwd: directory });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  test("native replies remain readable after cancellation and session teardown", async () => {
    const { directory } = await goProject();
    const revision = analyzeRevision(join(directory, "api.go"));
    const { module } = revision;
    function method(name: string) {
      const index = module.signatures.findIndex((signature) => signature.name === name);
      expect(index).toBeGreaterThanOrEqual(0);
      return index;
    }

    const artifact = await buildWorker(revision);
    try {
      let client!: NativeClient;
      const session = await startWorker(
        workerAssets(artifact.binary),
        (native) => {
          client = native;
          return protobufClient(module, native);
        },
        () => {},
      );
      let retained: Buffer;
      let snapshot: Buffer;
      try {
        // Keep the addon's Buffer itself, before decoding can copy it.
        const response = await client.send(method("PID"), Buffer.alloc(0));
        expect(response.code).toBe(0);
        retained = response.data;
        snapshot = Buffer.from(retained);
        expect(snapshot.length).toBeGreaterThan(0);

        const pending = client.send(method("Wait"), Buffer.alloc(0));
        const cancelWhenStarted = async () => {
          await waitUntil(
            async () => (await invokeWorker(session, "Waiting", {})) === true,
            "Go function to start",
          );
          client.cancel(pending);
        };
        await Promise.all([
          expect(pending).rejects.toMatchObject({ code: "GM_CANCELED" }),
          cancelWhenStarted(),
        ]);
        expect(await invokeWorker(session, "Value", {})).toBe(30);
      } finally {
        await session.stop();
      }
      expect(retained).toEqual(snapshot);
    } finally {
      await artifact.remove();
    }
  });
});

test("idle submissions and queued calls are delivered once across the initial loan size", async () => {
  const { directory, put } = await goProject();
  await put(
    "handoff.go",
    `package fixture

import "sync/atomic"

var calls atomic.Int32
func Mirror(data []byte) []byte { calls.Add(1); return data }
func Total() int32 { return calls.Load() }
`,
  );
  const revision = analyzeRevision(join(directory, "handoff.go"));
  const artifact = await buildWorker(revision);
  try {
    let client!: NativeClient;
    const session = await startWorker(
      workerAssets(artifact.binary),
      (native) => {
        client = native;
        return protobufClient(revision.module, native);
      },
      () => {},
    );
    try {
      const send = async (size: number, id: number) => {
        const data = Buffer.alloc(size, id);
        const result = await invokeWorker(session, "Mirror", { arg0: data });
        expect(Buffer.from(result as Uint8Array)).toEqual(data);
      };
      // Three bytes of protobuf tag and length precede these payloads.
      for (const size of [1020, 1021, 1022, 1021]) {
        await send(size, 1);
        await Promise.all(Array.from({ length: 32 }, (_, i) => send(size, i + 2)));
      }
      expect(await invokeWorker(session, "Total", {})).toBe(132);
      const call = client.send(
        revision.module.signatures.findIndex((s) => s.name === "Total"),
        Buffer.alloc(0),
      );
      client.close();
      await expect(call).rejects.toMatchObject({ code: "GM_CLOSED" });
    } finally {
      await session.stop();
    }
  } finally {
    await artifact.remove();
  }
});

test("terminating a Node worker releases a live iceoryx2 listener with pending calls", async () => {
  const { directory, put } = await goProject();
  const name = control.serviceName();
  const concurrency = 3;
  using _service = vi.spyOn(control, "serviceName").mockReturnValue(name);
  await put(
    "api.go",
    `package fixture

import (
  "os"
  "time"
)

var waiting = make(chan struct{})

func PID() int32 { return int32(os.Getpid()) }
func Wait() { close(waiting); time.Sleep(time.Minute) }
func AwaitWait() error {
  select {
  case <-waiting: return nil
  case <-time.After(5*time.Second): return os.ErrDeadlineExceeded
  }
}
`,
  );
  const revision = analyzeRevision(join(directory, "api.go"));
  const index = (name: string) => revision.module.signatures.findIndex((s) => s.name === name);
  const artifact = await buildWorker(revision);
  try {
    // Release the sole client slot after the handshake. Keep the child alive
    // while a worker thread takes ownership of the listener and then exits.
    const session = await startWorker(
      workerAssets(artifact.binary),
      (client) => {
        client.close();
        return protobufClient(revision.module, client);
      },
      () => {},
      { concurrency },
    );
    try {
      const worker = new Worker(
        `
      const {workerData,parentPort}=require("node:worker_threads");
      const {addon,name,pid,wait,barrier}=workerData;
      const client=require(addon).open(name,workerData.concurrency);
      client.send(pid,Buffer.alloc(0)).then(result=>{
        if (result.code !== 0) { throw new Error("PID failed"); }
        const early = () => parentPort.postMessage("Wait settled early");
        client.send(wait,Buffer.alloc(0)).then(early,early);
        return client.send(barrier,Buffer.alloc(0));
      }).then(result=>{
        if(result.code!==0){throw new Error("Waiting check failed");}
        parentPort.postMessage("listening");
      });
    `,
        {
          eval: true,
          workerData: {
            addon: createRequire(import.meta.url).resolve("../../../native/bindings/node/mapper.node"),
            name,
            concurrency,
            pid: index("PID"),
            wait: index("Wait"),
            barrier: index("AwaitWait"),
          },
        },
      );
      try {
        expect(await once(worker, "message")).toEqual(["listening"]);
      } finally {
        await worker.terminate();
      }
      const replacement = openClient(nativeDirectory(), name, concurrency);
      try {
        await replacement.connect();
        const send = protobufClient(revision.module, replacement);
        expect(await invokeWorker({ ...session, send }, "PID", {})).toBe(session.pid);
      } finally {
        replacement.close();
      }
    } finally {
      await session.stop();
    }
  } finally {
    await artifact.remove();
  }
});
