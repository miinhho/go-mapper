import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { statfsSync } from "node:fs";
import { used, mib, until } from "./api.mjs";

const fs = statfsSync("/dev/shm");
const capacity = fs.blocks * fs.bsize;
const parallel = Number(process.env.LANES);
function spawn(index) {
  const child = fork(new URL("./peer.mjs", import.meta.url));
  const exit = once(child, "exit");
  async function receive() {
    const abort = new AbortController();
    try {
      const [value] = await Promise.race([
        once(child, "message", { signal: abort.signal }),
        exit.then(([code, signal]) => {
          throw Error("peer stopped: " + (signal ?? code));
        }),
      ]);
      return value;
    } finally {
      abort.abort();
    }
  }
  return {
    ready: receive(),
    send(command) {
      const result = receive();
      child.send({ command, index, parallel });
      return result;
    },
    async stop() {
      child.disconnect();
      assert.deepEqual(await exit, [0, null]);
    },
  };
}
const peers = Array.from({ length: 4 }, (_, index) => spawn(index));
const all = (command) => Promise.all(peers.map((peer) => peer.send(command)));
const before = await Promise.all(peers.map((peer) => peer.ready));
assert.equal(new Set(before).size, peers.length);
const idle = used();
let peak = idle;
const sample = setInterval(() => {
  peak = Math.max(peak, used());
}, 2);
const failures = await all("burst");
clearInterval(sample);
const rejected = failures.reduce((a, b) => a + b);
assert.equal(rejected > 0, capacity === 64 * mib);
assert(rejected < peers.length * parallel);
assert.deepEqual(await all("check"), before);
const retained = used();
assert.equal(await peers[0].send("cancel"), before[0]);
const afterCancel = used();
await peers[0].send("kill");
await until(() => used() < afterCancel, "shared memory release");
const afterKill = used();
const after = await all("check");
assert.notEqual(after[0], before[0]);
assert.deepEqual(after.slice(1), before.slice(1));
const afterRestart = used();
await Promise.all(peers.map((peer) => peer.stop()));
await until(() => used() <= fs.bsize, "worker cleanup");
console.log(
  JSON.stringify({
    capacity,
    parallel,
    rejected,
    idle,
    peak,
    retained,
    afterCancel,
    afterKill,
    afterRestart,
    afterStop: used(),
  }),
);
