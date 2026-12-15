import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { promiseHooks } from "node:v8";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { expect, test } from "vitest";

interface Client {
  connect(): Promise<unknown>;
  send(method: number, input: Uint8Array): Promise<{ code: number; data: Buffer }>;
  stream(method: number, input: Uint8Array, token: object): Promise<unknown>;
  next(token: object): Promise<unknown>;
  cancel(call: object): void;
  close(): void;
}

const require = createRequire(import.meta.url);
const addon = require.resolve("../../native/bindings/node/mapper.node");
const { open } = require(addon) as { open(name: string): Client };

test("the native binding validates the complete service name and message envelope", () => {
  expect(() => open("")).toThrow(TypeError);
  expect(() => open("service\0suffix")).toThrow(TypeError);
  const client = open(randomUUID());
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
  const client = open(name);
  const pending = client.connect();
  client.close();
  await expect(pending).rejects.toMatchObject({ code: "GM_CLOSED" });
  const replacement = open(name);
  replacement.close();
});

test("the input budget bounds concurrent copies and admits a larger request by itself", async () => {
  const client = open(randomUUID());
  const large = Buffer.alloc((16 << 20) + 1);
  try {
    const first = client.send(1, large);
    const blocked = client.send(2, Buffer.of(1));
    await Promise.all([
      expect(first).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(blocked).rejects.toMatchObject({ code: "GM_BUSY" }),
    ]);
    await expect(client.send(3, Buffer.of(1))).rejects.toMatchObject({ code: "GM_DISCONNECTED" });
  } finally {
    client.close();
  }
});

test("cancel identifies a single promise and remains safe after settlement", async () => {
  const client = open(randomUUID());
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

test("a stream accepts one read at a time and cancels by token", async () => {
  const client = open(randomUUID());
  const token = {};
  const input = Buffer.alloc(0);
  try {
    expect(() => Reflect.apply(client.stream, client, [1, input])).toThrow(TypeError);
    const first = client.stream(1, input, token);
    const duplicate = client.stream(1, input, token);
    const concurrent = client.next(token);
    client.cancel(token);
    await Promise.all([
      expect(first).rejects.toMatchObject({ code: "GM_CANCELED" }),
      expect(duplicate).rejects.toMatchObject({ code: "GM_BUSY" }),
      expect(concurrent).rejects.toMatchObject({ code: "GM_BUSY" }),
    ]);
    await expect(client.next(token)).rejects.toMatchObject({ code: "GM_CLOSED" });
    await expect(client.stream(1, input, token)).rejects.toMatchObject({ code: "GM_DISCONNECTED" });
  } finally {
    client.close();
  }
});

test("a canceled stream can be replaced before the dispatcher runs", async () => {
  const client = open(randomUUID());
  const token = {};
  const input = Buffer.alloc(0);
  const first = client.stream(1, input, token);
  client.cancel(token);
  const replacement = client.stream(1, input, token);
  client.close();
  await Promise.all([
    expect(first).rejects.toMatchObject({ code: "GM_CANCELED" }),
    expect(replacement).rejects.toMatchObject({ code: "GM_CLOSED" }),
  ]);
});

test("streams reserve a slot and input space for ordinary calls", async () => {
  const client = open(randomUUID());
  const input = Buffer.alloc(1 << 20);
  const streams = Array.from({ length: 15 }, () => client.stream(1, input, {}));
  const overflow = client.stream(1, Buffer.alloc(0), {});
  const ordinary = client.send(1, Buffer.alloc(input.length + 1));
  client.close();
  await Promise.all([
    ...streams.map((stream) => expect(stream).rejects.toMatchObject({ code: "GM_CLOSED" })),
    expect(overflow).rejects.toMatchObject({ code: "GM_BUSY" }),
    expect(ordinary).rejects.toMatchObject({ code: "GM_CLOSED" }),
    expect(client.next({})).rejects.toMatchObject({ code: "GM_CLOSED" }),
  ]);
});

test("canceling the backlog tail preserves every other completion and releases its budget", async () => {
  const client = open(randomUUID());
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
    const rest = client.send(1, Buffer.alloc((16 << 20) - input.length));
    const exact = client.send(2, input);
    const over = client.send(3, Buffer.of(1));
    await Promise.all([
      expect(rest).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(exact).rejects.toMatchObject({ code: "GM_DISCONNECTED" }),
      expect(over).rejects.toMatchObject({ code: "GM_BUSY" }),
    ]);
  } finally {
    client.close();
  }
});

test("the native backlog is bounded and closing rejects every accepted call", async () => {
  const client = open(randomUUID());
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
    'const { workerData } = require("node:worker_threads"); globalThis.client = require(workerData.addon).open(workerData.service);',
    { eval: true, workerData: { addon, service: randomUUID() } },
  );
  try {
    await expect(once(worker, "exit")).resolves.toEqual([0]);
  } finally {
    await worker.terminate();
  }
});

test("terminating a worker with queued completions does not abort Node", async () => {
  const worker = new Worker(
    `
      const { workerData, parentPort } = require("node:worker_threads");
      const client = require(workerData.addon).open(workerData.service);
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
  const client = open(randomUUID());
  const stop = promiseHooks.onInit(() => client.close());
  let pending;
  try {
    pending = client.send(1, Buffer.of(1));
  } finally {
    stop();
  }
  await expect(pending).rejects.toMatchObject({ code: "GM_CLOSED" });
});
