import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createListener } from "go-content-mapper";
import { api, until, used } from "./api.mjs";
if (process.send) {
  const listener = createListener();
  await api.Register(listener.wrap((n) => n));
  process.send(await api.PID());
} else {
  const child = fork(new URL(import.meta.url));
  const exited = once(child, "exit");
  const [pid] = await Promise.race([
    once(child, "message"),
    exited.then(() => {
      throw Error("parent stopped before ready");
    }),
  ]);
  const before = used();
  child.kill("SIGKILL");
  await exited;
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (e) {
      assert.equal(e.code, "ESRCH");
      return true;
    }
  }, "orphan worker exit");
  const after = used();
  assert(after < before);
  console.log(JSON.stringify({ pid, before, after }));
}
