import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { analyzeRevision } from "../../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../../packages/go-content-mapper/dist/compiler/worker-build.js";

import type { Report } from "../core/report.ts";
import { callsFixture, type Sampling } from "../core/runner.ts";
import { collect } from "./trace.ts";

const echo = fileURLToPath(new URL("../native/echo", import.meta.url));
const child = fileURLToPath(new URL("./child.ts", import.meta.url));
const fixtures = [
  { name: "Add", input: "080a1014", output: "081e", reply: "add", peers: ["cpp", "go"] },
  { name: "EchoBytes", input: "0a020a14", output: "0a020a14", reply: "echo", peers: ["go", "cpp"] },
] as const;

interface Replay {
  fixture: (typeof fixtures)[number];
  method: number;
  peer: "cpp" | "go";
  binary: string;
  trace: boolean;
}

function replay({ fixture, method, peer, binary, trace }: Replay, { rounds, warmup }: Sampling) {
  const count = rounds + warmup;
  const directory = mkdtempSync(join(tmpdir(), "go-mapper-ipc-"));
  try {
    execFileSync(
      process.env.JS_BINARY__NODE_BINARY ?? process.execPath,
      [
        child,
        peer === "go" ? binary : echo,
        directory,
        String(method),
        fixture.input,
        fixture.output,
        String(count),
      ],
      {
        timeout: 60_000,
        env: {
          ...process.env,
          GO_MAPPER_BENCH_REPLY: fixture.reply,
          GO_MAPPER_BENCH_TRACE: trace ? directory : "",
          GO_MAPPER_BENCH_COUNT: trace ? String(count) : "0",
        },
      },
    );
    return collect(directory, count, warmup, trace, peer === "go");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function buildPeer(trace: boolean) {
  const flags = process.env.GOFLAGS;
  try {
    if (trace) {
      process.env.GOFLAGS = [flags, "-tags=gomapperbench"].filter(Boolean).join(" ");
    }
    const revision = analyzeRevision(callsFixture);
    const artifact = await buildWorker(revision, { trimpath: true });
    return { artifact, signatures: revision.module.signatures };
  } finally {
    if (flags === undefined) {
      delete process.env.GOFLAGS;
    } else {
      process.env.GOFLAGS = flags;
    }
  }
}

export async function ipc(trace: boolean, sampling: Sampling) {
  const samples: Report["samples"] = {};
  const { artifact, signatures } = await buildPeer(trace);
  try {
    for (const fixture of fixtures) {
      const method = signatures.findIndex((s) => s.name === fixture.name);
      assert(method >= 0, "Missing fixture " + fixture.name);

      for (const peer of fixture.peers) {
        const stages = replay({ fixture, method, peer, binary: artifact.binary, trace }, sampling);
        for (const [stage, values] of Object.entries(stages)) {
          samples[[peer, fixture.name, stage, "ns"].join(".")] = values;
        }
      }
    }
    return samples;
  } finally {
    await artifact.remove();
  }
}
