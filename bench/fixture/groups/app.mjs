import { readdirSync, readFileSync } from "node:fs";
import { hrtime } from "node:process";
import * as left from "./left/api.go";
import * as right from "./right/api.go";
import * as jobs from "./jobs/api.go";

const packages = [left, right, jobs];

// Measure first use of every package, excluding Node startup and imports.
const start = hrtime.bigint();
const replies = await Promise.all(packages.map((api) => api.PID()));
const elapsed = Number(hrtime.bigint() - start);
const workers = new Set(replies);
const sample = { firstBatchNs: elapsed, processes: workers.size };

// Every package requests the same dependency twice. Count actual factory calls.
const opens = await Promise.all([...packages, ...packages].map((api) => api.OpenPool()));
sample.pools = opens.filter(Boolean).length;

function schedulerSnapshot() {
  const threads = new Map();
  for (const pid of workers) {
    const tasks = `/proc/${pid}/task`;
    for (const tid of readdirSync(tasks)) {
      try {
        const values = readFileSync(`${tasks}/${tid}/schedstat`, "utf8");
        const [running, wait] = values.trim().split(/\s+/).map(Number);
        threads.set(tid, { running, wait });
      } catch (error) {
        // A runtime thread can exit between listing and reading its counters.
        if (error.code !== "ENOENT" && error.code !== "ESRCH") {
          throw error;
        }
      }
    }
  }
  if (!threads.size) {
    throw new Error("No worker thread scheduler counters available");
  }
  return threads;
}

// Three simultaneous, fixed-length SHA-256 chains in either process layout.
const before = process.platform === "linux" ? schedulerSnapshot() : undefined;
const started = hrtime.bigint();
const hashes = await Promise.all(packages.map((api) => api.Work()));
sample.wall = Number(hrtime.bigint() - started);
if (hashes.some((hash) => hash !== "fbaa67c8721dae798fc3251941eed2828f34d932348152c8bae68c703814b6fe")) {
  throw new Error("Unexpected CPU workload result");
}

if (process.platform === "linux") {
  // Sum worker thread CPU and runnable-but-unscheduled time. This includes
  // competition from other host processes and excludes blocked IPC time.
  sample.running = 0;
  sample.wait = 0;
  for (const [tid, current] of schedulerSnapshot()) {
    const previous = before.get(tid);
    sample.running += current.running - (previous?.running ?? 0);
    sample.wait += current.wait - (previous?.wait ?? 0);
  }

  // Sum unique workers only. RSS counts shared mappings in each process,
  // whereas PSS apportions each shared page among its users.
  sample.rss = 0;
  sample.pss = 0;
  for (const pid of workers) {
    const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
    sample.rss += Number(/^Rss:\s+(\d+) kB$/m.exec(rollup)[1]) * 1024;
    sample.pss += Number(/^Pss:\s+(\d+) kB$/m.exec(rollup)[1]) * 1024;
  }
}
console.log(JSON.stringify(sample));
