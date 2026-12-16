import assert from "node:assert/strict";
import { networkInterfaces } from "node:os";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createListener, withOptions } from "go-content-mapper";
import { api } from "./api.mjs";
if (process.env.QUOTAS === "1") {
  const limit = (name) => readFileSync("/sys/fs/cgroup/" + name + ".max", "utf8").trim();
  assert.equal(Number(limit("memory")), 512 * 1024 * 1024);
  assert.equal(Number(limit("pids")), 64);
  const [quota, period] = limit("cpu").split(" ").map(Number);
  assert.equal(quota / period, 0.5);
  assert.match(readFileSync("/proc/self/limits", "utf8"), /^Max open files +64 +64 /m);
}
assert.equal(process.arch, "x64");
assert.notEqual(process.getuid(), 0);
assert.deepEqual(
  Object.keys(networkInterfaces()).filter((name) => name !== "lo"),
  [],
);
assert.match(readFileSync("/proc/mounts", "utf8"), /^\S+ \/ \S+ ro,/m);
assert.equal(spawnSync("go", ["version"]).error?.code, "ENOENT");
async function* rows() {
  yield 1;
  yield 2;
}
const values = [];
for await (const item of api.Transform(rows(), async (x) => x * 2)) {
  values.push(item);
}
assert.deepEqual(values, [2, 4]);
const listener = createListener();
await api.Register(listener.wrap((x) => x + 1));
assert.equal(await api.Fire(41), 42);
listener.close();
await api.Unregister();
assert.deepEqual(await listener.closed, {});
const c = new AbortController();
const paused = withOptions(api.Pause, { signal: c.signal })(() => c.abort());
await assert.rejects(paused, { name: "AbortError" });
console.log(process.version, "ready");
