import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { goProject } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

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

describe("output streams", () => {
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

  test("subscriptions share capacity with calls and release the producer on break and worker exit", async () => {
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
const listeners = Array.from({ length: 31 }, () => api.Quiet()[Symbol.asyncIterator]());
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
});

describe("callbacks", () => {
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

  test("parallel callbacks correlate tuple replies and preserve the error contract", async () => {
    const result = await exercise(
      `
import "sync"

func Parallel(base int32, f func(int32) (int32, bool, error)) int32 {
  var wg sync.WaitGroup
  var values [4]int32
  for i := range values {
    wg.Add(1)
    go func() {
      defer wg.Done()
      n, ok, err := f(base + int32(i))
      if err != nil {
        values[i] = -1
      } else if ok {
        values[i] = n
      }
    }()
  }
  wg.Wait()
  return values[0]*1000 + values[1]*100 + values[2]*10 + values[3]
}
func Decide(f func() bool) bool { return f() }
func Recover(f func() (bool, error)) string {
  _, err := f()
  if err != nil {
    return err.Error()
  }
  return "ok"
}
`,
      `
import { withOptions } from "go-content-mapper";
const c = new AbortController();
const ready = Promise.withResolvers();
const late = Promise.withResolvers();
const canceled = withOptions(api.Decide, { signal: c.signal, timeout: { stream: false } })(() => {
  ready.resolve();
  return late.promise;
});
await ready.promise;
c.abort();
await assert.rejects(canceled, { name: "AbortError" });
const subsequent = api.Decide(() => false);
late.resolve(true);
assert.equal(await subsequent, false);
await assert.rejects(
  withOptions(api.Decide, { timeout: { stream: 100 } })(() => new Promise(() => {})),
  { name: "TimeoutError" },
);
await Promise.all(
  [1, 2, 3].map(async (base) => {
    const ready = Promise.withResolvers();
    const gates = Array.from({ length: 4 }, () => Promise.withResolvers());
    let entered = 0;
    const call = api.Parallel(base, async (n) => {
      if (++entered === 4) ready.resolve();
      await gates[n - base].promise;
      if (n === base + 3) throw new Error("skip");
      return [n, n !== base + 1];
    });
    await Promise.race([ready.promise, call]);
    for (const g of gates.reverse()) {
      g.resolve();
      await Promise.resolve();
    }
    assert.equal(await call, base * 1000 + (base + 2) * 10 - 1);
  }),
);
assert.equal(
  await api.Recover(() => {
    throw new Error("handled");
  }),
  "handled",
);
await assert.rejects(
  api.Recover(() => 123),
  /bool/i,
);
assert.equal(
  await api.Recover(() => {
    throw Object.create(null);
  }),
  "Callback failed",
);
assert.equal(await api.Recover(() => false), "ok");
assert.equal(await PID(), pid);
`,
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });
});

test("input iterators read on demand, propagate failures and release pending reads", async () => {
  const result = await exercise(
    `
import "iter"

func First(rows iter.Seq[int32], seen func(int32)) {
  for row := range rows {
    seen(row)
    break
  }
}
func Retry(rows iter.Seq2[int32, error]) (int32, error) {
  if _, err := Read(rows); err != nil {
    return Read(rows)
  }
  return 0, nil
}
func Read(rows iter.Seq2[int32, error]) (int32, error) {
  var n int32
  for row, err := range rows {
    if err != nil {
      return 0, err
    }
    n = n*10 + row
  }
  return n, nil
}
`,
    `
import { withOptions } from "go-content-mapper";
let closed = 0,
  reads = 0;
async function* rows() {
  try {
    reads++;
    yield 1;
    reads++;
    yield 2;
  } finally {
    closed++;
  }
}
await api.First(rows(), async (row) => {
  assert.equal(row, 1);
  assert.equal(await PID(), pid);
  assert.equal(reads, 1);
});
assert.equal(closed, 1);
assert.equal(await api.Read(rows()), 12);
assert.equal(await api.Read((async function* () {})()), 0);
const error = new Error("producer failed");
async function* bad() {
  throw error;
}
await assert.rejects(api.Read(bad()), /producer failed/);
let attempts = 0;
let returned = 0;
const retryable = {
  [Symbol.asyncIterator]() {
    if (++attempts === 1) {
      return {
        async next() { throw error; },
        async return() { returned++; return { done: true }; },
      };
    }
    assert.equal(returned, 1);
    return rows();
  },
};
assert.equal(await api.Retry(retryable), 12);
assert.equal(returned, 1);
await assert.rejects(
  api.First(bad(), () => {}),
  (e) => e === error,
);
await assert.rejects(
  api.Read(
    (async function* () {
      yield "invalid";
    })(),
  ),
  /iterator item/,
);
for (const crash of [false, true]) {
  const c = new AbortController();
  const started = Promise.withResolvers();
  const released = Promise.withResolvers();
  const input = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          started.resolve();
          return new Promise(() => {});
        },
        async return() {
          released.resolve();
          return { done: true };
        },
      };
    },
  };
  const call = assert.rejects(withOptions(api.Read, { signal: c.signal })(input));
  await started.promise;
  if (crash) await assert.rejects(Crash());
  else c.abort();
  await call;
  await released.promise;
  assert.equal(await api.Read(rows()), 12);
}
`,
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("listener lifetime survives registration, isolates old targets and ends on worker exit", async () => {
  const result = await exercise(
    `
import (
  "errors"
  "time"
)

type badError struct{}
func (badError) Error() string { panic("formatting failed") }
type Identifier struct { raw string }
func (v Identifier) MarshalText() ([]byte,error) { return []byte(v.raw),nil }
func (v *Identifier) UnmarshalText(data []byte) error {
  if string(data) == "panic" { return badError{} }
  if string(data) != "valid" { return errors.New("invalid identifier" + string([]byte{0xff})) }
  v.raw = string(data)
  return nil
}
var identifier func() Identifier
func OnIdentifier(f func() Identifier) { identifier = f }
func ResolveIdentifier() string { return identifier().raw }

var returned = make(chan struct{})

func DuringRegistration(f func()) { defer close(returned); f() }
func Returned()                   { <-returned }
func Later(f func())              { go func() { time.Sleep(25 * time.Millisecond); f() }() }
func Notify(f func())             { go f() }
func InvalidEvent() bool          { _, err := handlers[1](string([]byte{0xff})); return err != nil }

var handlers []func(string) (bool, error)

func Register(f func(string) (bool, error)) { handlers = append(handlers, f) }
func Fire(i int32) bool                     { ok, err := handlers[i]("event"); return ok && err == nil }
`,
    `
import { createListener, withOptions } from "go-content-mapper";
const invalid = createListener();
await api.OnIdentifier(invalid.wrap(() => "bad"));
assert.equal(await api.ResolveIdentifier(), "");
assert.match((await invalid.closed).error.message, /invalid identifier/);
const broken = createListener();
await api.OnIdentifier(broken.wrap(() => "panic"));
assert.equal(await api.ResolveIdentifier(), "");
assert.ok((await broken.closed).error instanceof TypeError);
const background = createListener();
const received = Promise.withResolvers();
await api.Later(background.wrap(() => received.resolve()));
await received.promise;
background.close();
const cancel = new AbortController();
const canceled = withOptions(api.DuringRegistration, { signal: cancel.signal, timeout: { stream: false } });
const shared = createListener();
await assert.rejects(
  canceled(
    shared.wrap(async () => {
      cancel.abort();
      await new Promise(() => {});
    }),
  ),
  { name: "AbortError" },
);
await api.Returned();
shared.close();
const failed = createListener();
const reason = new Error("handler failed");
await api.Notify(
  failed.wrap(() => {
    throw reason;
  }),
);
assert.equal((await failed.closed).error, reason);
const rejected = createListener();
await api.Notify(rejected.wrap(() => Promise.reject()));
assert.match((await rejected.closed).error.message, /Listener callback failed/);
const listener = createListener();
const entered = Promise.withResolvers();
const gate = Promise.withResolvers();
await api.Register(
  listener.wrap(async (event) => {
    if (event !== "event") throw new Error("invalid event");
    entered.resolve();
    return gate.promise;
  }),
);
for (let i = 0; i < 20; i++) assert.equal(await PID(), pid);
const pending = api.Fire(0);
await entered.promise;
listener.close();
listener.close();
assert.deepEqual(await listener.closed, {});
assert.equal(await pending, false);
gate.resolve(true);
const another = createListener();
await api.Register(another.wrap(() => true));
assert.equal(await api.Fire(0), false);
assert.equal(await api.InvalidEvent(), true);
assert.equal(await api.Fire(1), true);
await api.Register(() => true);
assert.equal(await api.Fire(2), false);
await assert.rejects(Crash());
assert.ok((await another.closed).error);
assert.notEqual(await PID(), pid);
`,
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
