import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promiseHooks } from "node:v8";
import { Worker } from "node:worker_threads";
import { describe, expect, onTestFinished, test } from "vitest";
import { openClient } from "../../../packages/go-content-mapper/src/platform/binding.js";

const addon = createRequire(import.meta.url).resolve("../../../native/bindings/node/mapper.node");
const capacity = 256;
const inputBudget = 16 << 20;

test.runIf(process.platform === "win32")("the addon loads when the Node executable is renamed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "go-mapper-host-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const host = join(directory, "app.exe");
  await copyFile(process.execPath, host);
  const output = execFileSync(host, ["-e", "console.log(typeof require(process.argv[1]).open)", addon], {
    cwd: directory,
    encoding: "utf8",
    env: { SystemRoot: process.env.SystemRoot, PATH: "" },
  });
  expect(output.trim()).toBe("function");
});

function open(concurrency = 32, service: string = randomUUID()) {
  const client = openClient(dirname(addon), service, concurrency);
  onTestFinished(() => client.close());
  return client;
}

function startWorker(scenario: "idle" | "listening" | "queued") {
  const worker = new Worker(join(import.meta.dirname, "../../fixtures/native-client-worker.ts"), {
    workerData: { addon, scenario, capacity },
  });
  onTestFinished(async () => {
    await worker.terminate();
  });
  return worker;
}

test("the native binding validates the complete service name and message envelope", () => {
  for (const limit of [0, 1.5, NaN, Infinity, 129]) {
    expect(() => open(limit)).toThrow(RangeError);
  }
  expect(() => open(32, "")).toThrow(TypeError);
  expect(() => open(32, "service\0suffix")).toThrow(TypeError);

  const client = open();
  for (const method of [-1, 0.5, Infinity, NaN, 2 ** 32]) {
    expect(() => client.send(method, Buffer.alloc(0))).toThrow(RangeError);
  }
  expect(() => Reflect.apply(client.send, client, [1, new Uint16Array(1)])).toThrow(TypeError);
});

test("a pending handshake releases its listener on close", async () => {
  const name = randomUUID();
  const client = open(32, name);
  const pending = client.connect();
  client.close();

  await expect(pending).rejects.toMatchObject({ code: "GM_CLOSED" });
  expect(() => open(32, name)).not.toThrow();
});

describe("call scheduling and backpressure", () => {
  test("the input budget bounds concurrent copies and admits a larger request by itself", async () => {
    const client = open();
    const large = Buffer.alloc(inputBudget + 1);

    // A direct send needs no queued copy. Both calls can reach dispatch.
    const direct = client.send(1, large);
    const queued = client.send(2, Buffer.of(1));
    await Promise.all([
      expect(direct).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(queued).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
    ]);

    // Behind a handshake the oversized copy must occupy the queue alone.
    const handshake = client.connect();
    const first = client.send(1, large);
    const blocked = client.send(2, Buffer.of(1));
    client.cancel(handshake);

    await Promise.all([
      expect(handshake).rejects.toMatchObject({ code: "GM_CANCELED" }),
      expect(first).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(blocked).rejects.toMatchObject({ code: "GM_BUSY" }),
    ]);
    await expect(client.send(3, Buffer.of(1))).rejects.toMatchObject({ code: "GM_DISCONNECTED" });
  });

  test("settlement hooks can cancel the next queued call while replies are dispatched", async () => {
    const client = open(2);
    const first = client.send(1, Buffer.alloc(0));
    const second = client.send(2, Buffer.alloc(0));
    const third = client.send(3, Buffer.alloc(0));

    const stop = promiseHooks.onSettled((promise) => {
      if (promise === first) {
        client.cancel(second);
      }
    });
    onTestFinished(() => {
      stop();
    });

    await Promise.all([
      expect(first).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(second).rejects.toMatchObject({ code: "GM_CANCELED" }),
      expect(third).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
    ]);
  });

  test("closing from a promise init hook cannot strand a submission", async () => {
    const client = open();
    const stop = promiseHooks.onInit(() => client.close());
    let pending;
    try {
      pending = client.send(1, Buffer.of(1));
    } finally {
      stop();
    }

    await expect(pending).rejects.toMatchObject({ code: "GM_CLOSED" });
  });

  test("nested calls use every available slot and fail immediately at capacity", async () => {
    const client = open(2);
    const input = Buffer.alloc(0);
    const first = client.send(1, input);
    const second = client.send(1, input, true);
    const blocked = client.send(1, input, true);

    client.cancel(first);
    const replacement = client.send(1, input, true);
    const queued = client.send(1, input);
    client.close();

    await Promise.all([
      expect(first).rejects.toMatchObject({ code: "GM_CANCELED" }),
      expect(blocked).rejects.toMatchObject({ code: "GM_BUSY" }),
      ...[second, replacement, queued].map((call) =>
        expect(call).rejects.toMatchObject({ code: "GM_CLOSED" }),
      ),
    ]);
  });

  test("canceling the backlog tail preserves every other completion and releases its budget", async () => {
    const client = open();
    const input = Buffer.alloc(inputBudget / capacity);
    const calls = Array.from({ length: capacity }, (_, method) => client.send(method, input));
    const tail = calls[calls.length - 1];

    client.cancel(tail);
    client.cancel(tail);
    await Promise.all(
      calls.map((call) =>
        expect(call).rejects.toMatchObject({ code: call === tail ? "GM_CANCELED" : "GM_DISCONNECTED" }),
      ),
    );

    // Canceling again after settlement must leave the next queue intact.
    const handshake = client.connect();
    const rest = client.send(1, Buffer.alloc(inputBudget - input.length));
    client.cancel(tail);
    const exact = client.send(2, input);
    const over = client.send(3, Buffer.of(1));
    client.cancel(handshake);

    await Promise.all([
      expect(handshake).rejects.toMatchObject({ code: "GM_CANCELED" }),
      expect(rest).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(exact).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(over).rejects.toMatchObject({ code: "GM_BUSY" }),
    ]);
  });

  test("the native backlog is bounded and closing rejects every accepted call", async () => {
    const client = open();
    const input = Buffer.alloc(0);
    const calls = Array.from({ length: capacity }, () => client.send(1, input));
    const overflow = client.send(1, input);

    client.close();
    client.close();

    await Promise.all([
      ...calls.map((call) => expect(call).rejects.toMatchObject({ code: "GM_CLOSED" })),
      expect(overflow).rejects.toMatchObject({ code: "GM_BUSY" }),
      expect(client.send(1, input)).rejects.toMatchObject({ code: "GM_CLOSED" }),
    ]);
  });
});

describe("worker thread lifetime", () => {
  test("an idle client allows a worker thread to exit", async () => {
    const worker = startWorker("idle");
    await expect(once(worker, "exit")).resolves.toEqual([0]);
  });

  test("a live listener keeps its worker thread running until released", async () => {
    const worker = startWorker("listening");
    const messages: unknown[] = [];
    worker.on("message", (message) => messages.push(message));

    await expect(once(worker, "exit")).resolves.toEqual([0]);
    expect(messages).toEqual(["alive"]);
  });

  test("terminating a worker with queued completions does not abort Node", async () => {
    const worker = startWorker("queued");
    const queued = Promise.race([once(worker, "message"), once(worker, "exit")]);
    await expect(queued).resolves.toEqual(["queued"]);
    await expect(worker.terminate()).resolves.toBe(1);
  });
});
