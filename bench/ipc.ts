import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeRevision } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../packages/go-content-mapper/dist/compiler/worker-build.js";
import type { Report } from "./report.ts";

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
    const row = line.trim().split(" ").map(BigInt);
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

export async function ipc(trace: boolean, { rounds, warmup }: { rounds: number; warmup: number }) {
  const count = rounds + warmup;
  const samples: Report["samples"] = {};
  const cpp = fileURLToPath(new URL("./native/echo", import.meta.url));
  const child = fileURLToPath(new URL("./ipc-child.ts", import.meta.url));
  const source = fileURLToPath(new URL("./fixture/calls.go", import.meta.url));
  if (trace) {
    process.env.GOFLAGS = [process.env.GOFLAGS, "-tags=gomapperbench"].filter(Boolean).join(" ");
  }
  const revision = analyzeRevision(source);
  const artifact = await buildWorker(revision, { trimpath: true });
  try {
    for (const fixture of ["Add", "EchoBytes"]) {
      const method = revision.module.signatures.findIndex((s) => s.name === fixture);
      assert(method >= 0);
      const add = fixture === "Add";
      const input = add ? "080a1014" : "0a020a14";
      const output = add ? "081e" : input;
      for (const peer of add ? ["cpp", "go"] : ["go", "cpp"]) {
        const directory = mkdtempSync(join(tmpdir(), "go-mapper-ipc-"));
        try {
          const binary = peer === "go" ? artifact.binary : cpp;
          const env = {
            ...process.env,
            GO_MAPPER_BENCH_REPLY: add ? "add" : "echo",
            GO_MAPPER_BENCH_TRACE: trace ? directory : "",
            GO_MAPPER_BENCH_COUNT: trace ? String(count) : "0",
          };
          execFileSync(
            process.env.JS_BINARY__NODE_BINARY ?? process.execPath,
            [child, binary, directory, String(method), input, output, String(count)],
            { env, timeout: 60000 },
          );
          for (const [stage, values] of Object.entries(
            collect(directory, count, warmup, trace, peer === "go"),
          )) {
            samples[[peer, fixture, stage, "ns"].join(".")] = values;
          }
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      }
    }
    return samples;
  } finally {
    await artifact.remove();
  }
}
