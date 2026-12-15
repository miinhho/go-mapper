import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { analyzeRevision } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../packages/go-content-mapper/dist/compiler/worker-build.js";
import { openClient } from "../packages/go-content-mapper/dist/platform/binding.js";
import { nativeDirectory } from "../packages/go-content-mapper/dist/platform/platform.js";

const observer = fileURLToPath(
  new URL("../native/tests/observe" + (process.platform === "win32" ? ".exe" : ""), import.meta.url),
);

function snapshot() {
  const rows = execFileSync(observer, [], { encoding: "utf8" }).trim().split(/\r?\n/);
  return {
    services: rows.filter((row) => row.startsWith("service ")).map((row) => row.slice(8)),
    nodes: (pid: number) => rows.filter((row) => row.split(" ")[1] === String(pid)),
  };
}

function open() {
  const service = "gomapper-probe-" + randomBytes(24).toString("hex");
  return { client: openClient(nativeDirectory(), service), service };
}

async function host(binary: string, phase: string) {
  const { client, service } = open();
  if (phase === "siblings") {
    const other = open();
    // The observer is a child with no session token. Check its output against
    // the session names the parent assigned.
    const view = snapshot();
    assert(view.services.includes(service) && view.services.includes(other.service));
    assert.equal(view.nodes(process.pid).length, 2);
    console.log("siblings", view.services.length);
    process.stdin.once("data", () => {
      other.client.close();
      client.close();
      process.stdin.pause();
    });
    return;
  }

  const child = spawn(binary, [], {
    env: { ...process.env, GO_MAPPER_SHM_NAME: service },
    stdio: ["pipe", "inherit", "inherit"],
  });
  child.stdin.on("error", () => {});
  child.stdin.write(phase === "blocked" ? "b" : "a");
  process.stdin.on("data", (command) => {
    if (command.toString() === "drop") {
      client.close();
      console.log("dropped");
    } else {
      child.stdin.end();
      process.stdin.pause();
    }
  });
  child.once("exit", () => client.close());
  if (phase === "before-connect" || phase === "blocked") {
    return;
  }
  await client.connect();
  if (phase === "in-flight") {
    await client.send(0, Buffer.alloc(0));
  } else {
    console.log("connected");
  }
}

function parent(binary: string, phase: string) {
  const proc = spawn(process.execPath, [import.meta.filename, binary, phase], {
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 15000,
  });
  assert(proc.pid);
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const closed = once(proc, "close");
  const read = async (tag: string) => {
    const line = (await lines.next()).value;
    assert(line && line.startsWith(tag), `Expected ${tag}, received ${line}`);
    return line.split(" ");
  };
  return { proc, pid: proc.pid, read, closed, lines };
}

async function run(binary: string) {
  const a = parent(binary, "siblings");
  await a.read("siblings");
  const b = parent(binary, "siblings");
  try {
    console.log("services visible to second observer", (await b.read("siblings"))[1]);
    const view = snapshot();
    for (const { pid } of [a, b]) {
      const ids = view.nodes(pid);
      assert.equal(ids.length, 2);
      assert.notEqual(ids[0], ids[1]);
    }
  } finally {
    for (const peer of [a, b]) {
      peer.proc.stdin.end("stop");
      await peer.closed;
    }
  }

  // Do not open a new node until we have measured passive discovery after a crash.
  const stale = parent(binary, "siblings");
  await stale.read("siblings");
  const previous = snapshot().nodes(stale.pid);
  stale.proc.kill("SIGKILL");
  await stale.closed;
  await delay(500);
  const dead = snapshot();
  const fresh = open();
  const reopened = snapshot();
  const first = reopened.nodes(process.pid);
  fresh.client.close();
  const replacement = open();
  const second = snapshot().nodes(process.pid);
  replacement.client.close();
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.notDeepEqual(first, second);
  console.log("stale", {
    before: previous.length,
    afterCrash: dead.nodes(stale.pid).map((x) => x.split(" ")[0]),
    afterOpen: reopened.nodes(stale.pid).length,
    retainedServices: snapshot().services.length,
  });

  for (const phase of ["normal", "drop", "before-connect", "blocked", "idle", "in-flight"]) {
    const { proc, pid: hostPid, read, closed, lines } = parent(binary, phase);
    try {
      const [, pid, argc, env] = await read("init");
      assert.equal(argc, "1");
      assert.equal(env, "true");
      if (phase === "in-flight") {
        await read("in-flight");
      } else if (phase !== "before-connect" && phase !== "blocked") {
        await read("connected");
      }
      const initial = snapshot();
      if (phase === "drop") {
        proc.stdin.write("drop");
        await read("dropped");
      }
      if (phase === "idle" || phase === "drop") {
        await delay(1000);
        assert.equal(proc.exitCode, null);
        assert.equal(snapshot().nodes(Number(pid)).length, 1);
      }
      const start = performance.now();
      if (phase === "normal" || phase === "drop") {
        proc.stdin.end("stop");
      } else {
        proc.kill("SIGKILL");
      }
      const [code, signal] = await once(proc, "exit");
      if (phase === "normal" || phase === "drop") {
        assert.equal(code, 0);
      } else {
        assert.equal(signal, "SIGKILL");
      }
      const atExit = snapshot();
      const firstScanMs = Math.round(performance.now() - start);
      // The Go process inherits the parent's stdout. EOF requires both to close it.
      await closed;
      const exitUpperBoundMs = Math.round(performance.now() - start);
      assert((await lines.next()).done, `Worker survived parent shutdown in ${phase}`);
      const after = snapshot();
      console.log({
        phase,
        firstScanMs,
        exitUpperBoundMs,
        initial: initial.nodes(hostPid).length,
        parent: atExit.nodes(hostPid).map((x) => x.split(" ")[0]),
        child: atExit.nodes(Number(pid)).length,
        retainedNodes: after.nodes(hostPid).length + after.nodes(Number(pid)).length,
        retainedServices: after.services.length,
      });
    } finally {
      if (proc.exitCode === null && !proc.signalCode) {
        proc.kill("SIGKILL");
      }
    }
  }
}

const [binary, phase] = process.argv.slice(2);
if (binary) {
  await host(binary, phase);
} else {
  const fixture = fileURLToPath(new URL("./fixture/discovery/probe.go", import.meta.url));
  const artifact = await buildWorker(analyzeRevision(fixture));
  try {
    await run(artifact.binary);
  } finally {
    await artifact.remove();
  }
}
