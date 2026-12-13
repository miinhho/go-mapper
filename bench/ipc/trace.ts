import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Report } from "../core/report.ts";

const sites = ["enqueue", "submit", "publish", "accept", "reply", "receive", "notify", "deliver"];
const stages = [
  "deadline",
  "enqueue",
  "dispatch",
  "loan",
  "request",
  "handler",
  "response",
  "copy",
  "delivery",
  "resolve",
  "cleanup",
];
const inner = ["prepare", "dispatch", "invoke", "pickup", "response"];

function read(directory: string, file: string, count: number, columns = 1) {
  const lines = readFileSync(join(directory, file), "utf8").trim().split("\n");
  assert.equal(lines.length, count, file);
  return lines.map((line) => {
    const fields = line.trim().split(/\s+/);
    assert(
      fields.every((field) => /^\d+$/.test(field)),
      "Invalid trace data in " + file,
    );
    const row = fields.map(BigInt);
    assert.equal(row.length, columns, file);
    return row;
  });
}

export function collect(directory: string, count: number, warmup: number, trace: boolean, go: boolean) {
  const node = read(directory, "node.txt", count, 5);
  const marks = trace ? sites.map((site) => read(directory, site, count)) : [];
  const worker = trace && go ? read(directory, "go.txt", count + 1, 5) : undefined;
  const samples: Report["samples"] = {};
  function add(key: string, n: bigint) {
    assert(n >= 0n && n <= BigInt(Number.MAX_SAFE_INTEGER), "Invalid timestamp order at " + key);
    (samples[key] ??= []).push(Number(n));
  }
  for (let i = warmup; i < count; i++) {
    const [start, send, returned, resume, end] = node[i];
    assert(
      start <= send && send <= returned && returned <= resume && resume <= end,
      "Invalid Node timestamps",
    );
    add("total", end - start);
    add("sendSync", returned - send);
    if (trace) {
      const points = [start, send, ...marks.map((site) => site[i][0]), resume, end];
      stages.forEach((name, index) => add(name, points[index + 1] - points[index]));
      if (worker) {
        inner.forEach((name, index) => add("go." + name, worker[i][index]));
      }
    }
  }
  return samples;
}
