import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { promiseHooks } from "node:v8";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { expect, test } from "vitest";

interface Client {
  connect(): Promise<unknown>;
  send(method: number, input: Uint8Array, nested?: boolean): Promise<{ code: number; data: Buffer }>;
  onOperation(fn: () => void): void;
  cancel(call: object): void;
  close(): void;
}

const require = createRequire(import.meta.url);
const addon = require.resolve("../../native/bindings/node/mapper.node");
const { open } = require(addon) as { open(name: string, concurrency: number): Client };

test("the native binding validates the complete service name and message envelope", () => {
  for (const limit of [0, 1.5, NaN, Infinity, 129]) {
    expect(() => open(randomUUID(), limit)).toThrow(RangeError);
  }
  expect(() => open("", 32)).toThrow(TypeError);
  expect(() => open("service\0suffix", 32)).toThrow(TypeError);
  const client = open(randomUUID(), 32);
  try {
    for (const method of [-1, 0.5, Infinity, NaN, 2 ** 32]) {
      expect(() => client.send(method, Buffer.alloc(0))).toThrow(RangeError);
    }
    expect(() => Reflect.apply(client.send, client, [1, new Uint16Array(1)])).toThrow(TypeError);
  } finally {
    client.close();
  }
});

test("a pending handshake releases its listener on close", async () => {
  const name = randomUUID();
  const client = open(name, 32);
  const pending = client.connect();
  client.close();
  await expect(pending).rejects.toMatchObject({ code: "GM_CLOSED" });
  const replacement = open(name, 32);
  replacement.close();
});

test("the input budget bounds concurrent copies and admits a larger request by itself", async () => {
  const client = open(randomUUID(), 32);
  const large = Buffer.alloc((16 << 20) + 1);
  try {
    // With no server, the direct send will report disconnection on dispatch.
    // Its size must not consume the budget for a second call's queued copy.
    const direct = client.send(1, large);
    const queued = client.send(2, Buffer.of(1));
    await Promise.all([
      expect(direct).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(queued).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
    ]);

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
  } finally {
    client.close();
  }
});

test("cancel identifies a single promise and remains safe after settlement", async () => {
  const client = open(randomUUID(), 32);
  try {
    const first = client.send(1, Buffer.alloc(0));
    const second = client.send(2, Buffer.alloc(0));
    client.cancel(first);
    await Promise.all([
      expect(first).rejects.toMatchObject({ code: "GM_CANCELED" }),
      expect(second).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
    ]);
    client.cancel(first);
  } finally {
    client.close();
  }
});

test("settlement hooks can cancel the next queued call while replies are dispatched", async () => {
  const client = open(randomUUID(), 2);
  const first = client.send(1, Buffer.alloc(0));
  const second = client.send(2, Buffer.alloc(0));
  const third = client.send(3, Buffer.alloc(0));
  const stop = promiseHooks.onSettled((promise) => {
    if (promise === first) {
      client.cancel(second);
    }
  });
  try {
    await Promise.all([
      expect(first).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(second).rejects.toMatchObject({ code: "GM_CANCELED" }),
      expect(third).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
    ]);
  } finally {
    stop();
    client.close();
  }
});

test("nested calls use every available slot and fail immediately at capacity", async () => {
  const client = open(randomUUID(), 2);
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
    ...[second, replacement, queued].map((call) => expect(call).rejects.toMatchObject({ code: "GM_CLOSED" })),
  ]);
});

test("canceling the backlog tail preserves every other completion and releases its budget", async () => {
  const client = open(randomUUID(), 32);
  try {
    const input = Buffer.alloc(64 << 10);
    const calls = Array.from({ length: 256 }, (_, method) => client.send(method, input));
    const tail = calls[calls.length - 1];
    client.cancel(tail);
    client.cancel(tail);
    await Promise.all(
      calls.map((call) =>
        expect(call).rejects.toMatchObject({ code: call === tail ? "GM_CANCELED" : "GM_DISCONNECTED" }),
      ),
    );
    const handshake = client.connect();
    const rest = client.send(1, Buffer.alloc((16 << 20) - input.length));
    const exact = client.send(2, input);
    const over = client.send(3, Buffer.of(1));
    client.cancel(handshake);
    await Promise.all([
      expect(handshake).rejects.toMatchObject({ code: "GM_CANCELED" }),
      expect(rest).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(exact).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(over).rejects.toMatchObject({ code: "GM_BUSY" }),
    ]);
  } finally {
    client.close();
  }
});

test("the native backlog is bounded and closing rejects every accepted call", async () => {
  const client = open(randomUUID(), 32);
  const input = Buffer.alloc(0);
  const calls = Array.from({ length: 256 }, () => client.send(1, input));
  const overflow = client.send(1, input);
  client.close();
  client.close();
  await Promise.all([
    ...calls.map((call) => expect(call).rejects.toMatchObject({ code: "GM_CLOSED" })),
    expect(overflow).rejects.toMatchObject({ code: "GM_BUSY" }),
    expect(client.send(1, input)).rejects.toMatchObject({ code: "GM_CLOSED" }),
  ]);
});

test("an idle client allows a worker thread to exit", async () => {
  const worker = new Worker(
    'const { workerData } = require("node:worker_threads"); globalThis.client = require(workerData.addon).open(workerData.service, 32); client.onOperation(() => {});',
    { eval: true, workerData: { addon, service: randomUUID() } },
  );
  try {
    await expect(once(worker, "exit")).resolves.toEqual([0]);
  } finally {
    await worker.terminate();
  }
});

test("a live listener keeps its worker thread running until released", async () => {
  const worker = new Worker(
    `
      const { workerData, parentPort } = require("node:worker_threads");
      const client = require(workerData.addon).open(workerData.service, 32);
      client.onOperation(() => {});
      client.keepAlive(true);
      setTimeout(() => {
        parentPort.postMessage("alive");
        client.keepAlive(false);
      }, 20).unref();
    `,
    { eval: true, workerData: { addon, service: randomUUID() } },
  );
  try {
    const messages: unknown[] = [];
    worker.on("message", (message) => messages.push(message));
    await expect(once(worker, "exit")).resolves.toEqual([0]);
    expect(messages).toEqual(["alive"]);
  } finally {
    await worker.terminate();
  }
});

test("terminating a worker with queued completions does not abort Node", async () => {
  const worker = new Worker(
    `
      const { workerData, parentPort } = require("node:worker_threads");
      const client = require(workerData.addon).open(workerData.service, 32);
      for (let method = 0; method < 256; method++) {
        client.send(method, Buffer.of(1)).catch(() => {});
      }
      parentPort.postMessage("queued");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    `,
    { eval: true, workerData: { addon, service: randomUUID() } },
  );
  try {
    await expect(once(worker, "message")).resolves.toEqual(["queued"]);
  } finally {
    await worker.terminate();
  }
});

test("closing from a promise init hook cannot strand a submission", async () => {
  const client = open(randomUUID(), 32);
  const stop = promiseHooks.onInit(() => client.close());
  let pending;
  try {
    pending = client.send(1, Buffer.of(1));
  } finally {
    stop();
  }
  await expect(pending).rejects.toMatchObject({ code: "GM_CLOSED" });
});
