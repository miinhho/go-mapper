import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { createWorker } from "../../packages/go-content-mapper/dist/runtime/worker-session.js";
import type { Report } from "../core/report.ts";
import { command } from "../core/runner.ts";

type Worker = ReturnType<typeof createWorker>;

// Linux reports user and system CPU in clock ticks, including all worker threads.
// The command name in field 2 can contain spaces and parentheses.
function cpuTicks(pid: number) {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return Number(fields[11]) + Number(fields[12]);
}

export async function sampleWakeup(worker: Worker, rounds: number) {
  const samples: Report["samples"] = {};
  const { pid } = await worker.start();
  assert.equal(await worker.call("Add", [10, 20]), 30);

  if (process.platform === "linux" && pid) {
    const rate = Number(command("getconf", "CLK_TCK"));
    const before = cpuTicks(pid);
    const node = process.cpuUsage();
    const start = performance.now();
    await delay(3000);
    const elapsed = performance.now() - start;
    const { user, system } = process.cpuUsage(node);
    samples["idle.worker.percentOfCore"] = [((cpuTicks(pid) - before) * 100_000) / (rate * elapsed)];
    samples["idle.node.percentOfCore"] = [(user + system) / (10 * elapsed)];
  }

  // Leave both dispatchers idle between requests. Exclude the gap itself.
  const wakeup: number[] = [];
  for (let i = 0; i < rounds; i++) {
    await delay(6);
    const start = process.hrtime.bigint();
    const value = await worker.call("Add", [10, 20]);
    wakeup.push(Number(process.hrtime.bigint() - start));
    assert.equal(value, 30);
  }
  samples["prebuilt.addAfterIdle.ns"] = wakeup;
  return samples;
}
