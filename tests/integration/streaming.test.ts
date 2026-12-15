import { join } from "node:path";
import { expect, test } from "vitest";
import { goProject } from "../support/go-project.js";
import { runNode } from "../support/process.js";

async function exercise(go: string, script: string) {
  const { directory, put } = await goProject();
  await put("stream.go", "package fixture\n" + go);
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { PID, Crash } from "./api.go";
import * as api from "./stream.go";
const pid = await PID();
${script}`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")]);
  return result;
}

test("iterators preserve order and byte ownership across pauses and surface terminal errors", async () => {
  const result = await exercise(
    `
import (
  "errors"
  "iter"
)

func Bytes() iter.Seq[[]byte] {
  return func(yield func([]byte) bool) {
    buf := make([]byte, 1)
    for i := range 256 {
      buf[0] = byte(i)
      if !yield(buf) { return }
    }
  }
}

func Fail() iter.Seq2[int32, error] {
  return func(yield func(int32, error) bool) {
    if yield(0, nil) { yield(1, errors.New("stream interrupted")) }
  }
}
`,
    `
const streams = Array.from({ length: 4 }, () => api.Bytes());
await Promise.all(streams.map(async (stream) => {
  const received = [];
  for await (const bytes of stream) {
    received.push(bytes);
    if (received.length % 32 === 1) assert.equal(await PID(), pid);
  }
  assert.equal(received.length, 256);
  received.forEach((bytes, i) => assert.deepEqual([...bytes], [i]));
}));
const items = [];
await assert.rejects(async () => {
  for await (const item of api.Fail()) items.push(item);
}, /stream interrupted/);
assert.deepEqual(items, [0]);
assert.equal(await PID(), pid);
`,
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("subscriptions leave room for calls and release the producer on break and worker exit", async () => {
  const result = await exercise(
    `
import (
  "context"
  "iter"
  "sync/atomic"
)

var attempts atomic.Int32
var stopped = make(chan struct{}, 32)

func Events(ctx context.Context) iter.Seq[int32] {
  return func(yield func(int32) bool) {
    defer func() { <-ctx.Done(); stopped <- struct{}{} }()
    for yield(attempts.Add(1)) {}
  }
}

func Attempts() int32 { return attempts.Load() }
func WaitStopped() { <-stopped }

func Quiet(ctx context.Context) iter.Seq[string] {
  return func(yield func(string) bool) {
    if yield("connected") { <-ctx.Done() }
  }
}
`,
    `
for (let i = 0; i < 20; i++) {
  const before = await api.Attempts();
  for await (const event of api.Events()) {
    assert.equal(event, before + 1);
    assert.equal(await PID(), pid);
    assert.ok((await api.Attempts()) - before <= 3);
    break;
  }
  await api.WaitStopped();
}
const listeners = Array.from({ length: 15 }, () => api.Quiet()[Symbol.asyncIterator]());
for (const listener of listeners) assert.equal((await listener.next()).value, "connected");
assert.equal(await PID(), pid);
await Promise.all(listeners.map(listener => listener.return()));
const listener = api.Quiet()[Symbol.asyncIterator]();
assert.equal((await listener.next()).value, "connected");
const waiting = assert.rejects(listener.next());
await assert.rejects(Crash());
await waiting;
assert.notEqual(await PID(), pid);
`,
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("mixed outputs preserve nil, zero, ordering and cancellation across calls", async () => {
  const result = await exercise(
    `
import (
  "context"
  "iter"
)

func Scan(ctx context.Context, start func(), label string, report func(int32, bool, *string), note func(*string)) iter.Seq[*string] {
  start()
  return func(yield func(*string) bool) {
    report(0, false, nil)
    note(nil)
    if !yield(nil) { return }
    report(1, true, &label)
    note(&label)
    if !yield(&label) { return }
    if label == "stop" { <-ctx.Done() }
  }
}
`,
    `
const scan = async (label) => {
  const seen = [];
  const items = api.Scan(
    () => seen.push("start"),
    label,
    async (...args) => {
      await Promise.resolve();
      seen.push(args);
    },
    item => seen.push(["note", item])
  );
  assert.deepEqual(seen, []);
  for await (const value of items) seen.push(["item", value]);
  assert.deepEqual(seen, ["start", [0, false, null], ["note", null], ["item", null],
    [1, true, label], ["note", label], ["item", label]]);
};
await Promise.all([scan("a"), scan("b")]);
const failure = new Error("callback failed");
const failed = api.Scan(() => {}, "stop", n => { if (n) throw failure; }, () => {})[Symbol.asyncIterator]();
assert.equal((await failed.next()).value, null);
await assert.rejects(failed.next(), error => error === failure);
await scan("recovered");
assert.equal(await PID(), pid);
`,
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("progress callbacks finish in order before the result and a failed callback cancels Go", async () => {
  const result = await exercise(
    `
import "context"

var stopped = make(chan struct{})

func Count(start int32, progress func(int32)) int32 {
  for i := range int32(20) { progress(start + i) }
  return start + 20
}

func Invalid(ctx context.Context, progress func(string)) {
  progress(string([]byte{0xff}))
  <-ctx.Done()
}

func Watch(ctx context.Context, progress func(int32)) {
  defer close(stopped)
  progress(1)
  <-ctx.Done()
}

func WaitStopped() { <-stopped }
`,
    `
await Promise.all([10, 100].map(async start => {
  const seen = [];
  const result = await api.Count(start, async value => {
    await Promise.resolve();
    seen.push(value);
  });
  assert.deepEqual(seen, Array.from({ length: 20 }, (_, i) => start + i));
  assert.equal(result, start + 20);
}));
await assert.rejects(api.Invalid(() => {}), /invalid UTF-8/);
await assert.rejects(api.Watch(() => { throw new Error("stop here"); }), /stop here/);
await api.WaitStopped();
assert.equal(await PID(), pid);
`,
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
