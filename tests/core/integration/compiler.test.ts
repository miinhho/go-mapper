import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { analyze } from "../../../packages/go-content-mapper/dist/compiler/analyze.js";
import {
  analyzer,
  staleRevisionExitCode,
} from "../../../packages/go-content-mapper/dist/compiler/workspace.js";
import { compileSignature } from "../../../packages/go-content-mapper/dist/types/compile.js";
import { compiler, root, runNode } from "../../support/process.js";

test("only stale revisions return the retryable analyzer status", () => {
  const file = join(root, "tests", "fixtures", "arithmetic", "math.go");
  function check(args: string[], input: string, message: string, status = 1) {
    const result = spawnSync(analyzer(), args, { input, encoding: "utf8", windowsHide: true });
    expect(result.status, result.stderr).toBe(status);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(message);
  }
  check(["--buid"], "", "--buid");
  check(["--build", "--check"], "", "at most one");
  check([], "{}", "file");
  check([], JSON.stringify({ file, watch: true }), "runtime");
  check(["--build"], "{", "decode build");
  check(["--build"], "{}", "entries");
  const entries = [{ file, package: "api", stamp: "old" }, {}];
  check(["--build"], JSON.stringify({ entries, runtimeDir: "runtime", output: "worker" }), "stamp");
  check(["--check"], JSON.stringify({ file }), "stamp");
  check(["--check"], JSON.stringify({ file, stamp: "old" }), "sources changed", staleRevisionExitCode);
});

test("tsc rejects a Go export declared only in a sibling file", () => {
  const result = runNode([
    compiler,
    "--runExternalCode",
    "--pretty",
    "false",
    "-p",
    "tests/fixtures/tsconfig.invalid.json",
  ]);
  expect(result.status, result.stdout + result.stderr).not.toBe(0);
  expect(result.stdout).toMatch(
    /invalid\.ts\(1,\d+\): error TS2305: Module.*has no exported member 'Double'/,
  );
});

describe("runtime analysis", () => {
  test("runtime analysis returns export metadata without editor declarations", () => {
    const path = join(root, "tests", "fixtures", "arithmetic", "math.go");
    const editor = analyze(path);
    const runtime = analyze(path, { runtime: true });
    expect(editor).not.toHaveProperty("rules");
    expect(runtime.names).toEqual(editor.names);
    expect(runtime.signatures.map(({ name }) => name)).toContain("Double");
    expect(runtime).not.toHaveProperty("mappings");
    expect(runtime).not.toHaveProperty("text");
    expect(runtime).not.toHaveProperty("worker");
    expect(runtime).not.toHaveProperty("workspace");
    expect(runtime).not.toHaveProperty("watchFiles");
    expect(runtime).not.toHaveProperty("watchDirs");
  });

  test("runtime codecs apply numeric rules from the analyzer", () => {
    const { rules } = analyze(join(root, "tests", "core", "types", "batch.go"), { runtime: true });
    expect(rules.scalars.duration).toEqual(rules.scalars.int64);
    expect(rules.scalars.int).toEqual(rules.scalars.int64);
    expect(rules.scalars.uint).toEqual(rules.scalars.uint64);

    const cases = [
      { kind: "int8", input: -128, expected: -128, invalid: -129 },
      { kind: "uint64", input: (1n << 64n) - 1n, expected: (1n << 64n) - 1n, invalid: -1n },
      { kind: "float32", input: 0.1, expected: Math.fround(0.1), invalid: 1e100 },
    ] as const;
    for (const { kind, input, expected, invalid } of cases) {
      const type = { kind };
      const codec = compileSignature({ name: kind, params: [type], result: type }, rules);
      const encoded = codec.encode([input]).arg0;
      expect(encoded, kind).toBe(expected);
      expect(codec.decode(encoded), kind).toBe(expected);
      expect(() => codec.encode([invalid]), kind).toThrow(TypeError);
    }
  });
});
