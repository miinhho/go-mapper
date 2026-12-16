import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { setImmediate } from "node:timers/promises";
import { createListener } from "go-content-mapper";
import { api, used } from "./api.mjs";

function setting(name, max) {
  const value = Number(process.env[name]);
  assert(Number.isSafeInteger(value) && value > 0 && value <= max, name + " must be 1.." + max);
  return value;
}
const rounds = setting("ROUNDS", 10000);
const parallel = setting("PARALLEL", 128);
const bytes = setting("BYTES", 16 * 1024 * 1024);
const pid = await api.PID();
const payload = new Uint8Array(bytes);
for (let i = 0; i < bytes; i++) {
  payload[i] = i % 251;
}
assert.deepEqual(await api.Echo(payload), payload);

async function sample(completed) {
  const { HeapBytes, HeapObjects, Goroutines } = await api.Collect();
  assert.equal(typeof HeapBytes, "bigint");
  assert.equal(typeof HeapObjects, "bigint");
  assert.equal(typeof Goroutines, "number");
  global.gc();
  const { rss, heapUsed, arrayBuffers } = process.memoryUsage();
  return {
    completed,
    shm: used(),
    node: { rss, heapUsed, arrayBuffers },
    go: { heapBytes: Number(HeapBytes), heapObjects: Number(HeapObjects), goroutines: Goroutines },
  };
}
console.log(JSON.stringify(await sample(0)));
for (let i = 1; i <= rounds; i++) {
  await Promise.all(
    Array.from({ length: parallel }, async (_, lane) => {
      const data = new Uint8Array(4);
      new DataView(data.buffer).setUint32(0, i * parallel + lane);
      assert.deepEqual(await api.Echo(data), data);
    }),
  );
  const listener = createListener();
  await api.Register(listener.wrap((n) => n + i));
  assert.equal(await api.Fire(1), i + 1);
  await api.Unregister();
  listener.close();
  assert.deepEqual(await listener.closed, {});
  payload[0] = i % 256;
  assert.deepEqual(await api.Echo(payload), payload);
  if (i % Math.ceil(rounds / 10) === 0 || i === rounds) {
    console.log(JSON.stringify(await sample(i)));
  }
}
// Only count deadline timers created once the worker is warm.
const pending = new Set();
const hook = createHook({
  init(id, type) {
    if (type === "Timeout") {
      pending.add(id);
    }
  },
  destroy(id) {
    pending.delete(id);
  },
}).enable();
try {
  for (let i = 0; i < rounds; i++) {
    assert.equal(await api.PID(), pid);
  }
  await setImmediate();
  await setImmediate();
  assert.equal(pending.size, 0, "Completed calls retained deadline timers");
} finally {
  hook.disable();
}
console.log(JSON.stringify({ rounds, parallel, bytes, remainingTimers: pending.size }));
