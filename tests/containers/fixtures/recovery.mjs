import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createListener, withOptions } from "go-content-mapper";
import { api, until, used } from "./api.mjs";
async function occupy(signal) {
  const gates = [Promise.withResolvers(), Promise.withResolvers()];
  const results = Promise.allSettled(
    gates.map((gate) => withOptions(api.Pause, { signal })(() => gate.resolve())),
  );
  await Promise.race([
    Promise.all(gates.map((g) => g.promise)),
    results.then((out) => {
      throw new Error(JSON.stringify(out));
    }),
  ]);
  return { results };
}
// Two active calls count towards the native limit of 256 outstanding calls.
const backlog = process.env.SATURATE === "1" ? 256 - 2 : 1;
const samples = [];
for (let i = 0; i < Number(process.env.CYCLES); i++) {
  const pid = await api.PID();
  const active = new AbortController();
  const { results } = await occupy(active.signal);
  const queued = Array.from({ length: backlog }, () => new AbortController());
  const increments = Promise.allSettled(queued.map(({ signal }) => withOptions(api.Increment, { signal })()));
  await setImmediate();
  if (process.env.SATURATE === "1") {
    await assert.rejects(api.Count(), { code: "GM_BUSY" });
  }
  for (const controller of queued.toReversed()) {
    controller.abort();
  }
  for (const [i, outcome] of (await increments).entries()) {
    assert.equal(outcome.status, "rejected");
    assert.equal(outcome.reason, queued[i].signal.reason);
  }
  active.abort();
  for (const r of await results) {
    assert.equal(r.status, "rejected");
    assert.equal(r.reason, active.signal.reason);
  }
  await until(async () => (await api.Blocked()) === 0, "cancellation");
  assert.equal(await api.Count(), 0);
  assert.equal(await api.PID(), pid);
  const afterCancel = used();
  const listener = createListener();
  await api.Register(listener.wrap((n) => n));
  const pending = await occupy(new AbortController().signal);
  const waiting = Promise.allSettled(Array.from({ length: backlog }, () => api.Increment()));
  await setImmediate();
  process.kill(pid, "SIGKILL");
  for (const r of [...(await pending.results), ...(await waiting)]) {
    assert.equal(r.status, "rejected");
    assert.match(String(r.reason), /Go worker stopped|disconnected/i);
  }
  assert((await listener.closed).error instanceof Error);
  const afterKill = used();
  const [next, shared] = await Promise.all([api.PID(), api.PID()]);
  assert.notEqual(next, pid);
  assert.equal(next, shared);
  assert.equal(await api.Blocked(), 0);
  samples.push({ pid, next, backlog, afterCancel, afterKill, afterRestart: used() });
}
console.log(JSON.stringify(samples));
