import * as api from "./probe.go";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { statfsSync } from "node:fs";
export { api };
export const mib = 1024 * 1024;
const mount = statfsSync("/dev/shm");
assert.equal(mount.blocks * mount.bsize, Number(process.env.EXPECTED_SHM) * mib);
export function used() {
  const fs = statfsSync("/dev/shm");
  return (fs.blocks - fs.bfree) * fs.bsize;
}
export async function until(condition, label) {
  const deadline = performance.now() + 10000;
  while (!(await condition())) {
    assert(performance.now() < deadline, "Timed out waiting for " + label);
    await delay(10);
  }
}
