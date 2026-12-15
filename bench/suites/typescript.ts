import assert from "node:assert/strict";
import { resolve } from "node:path";

import { analyzeRevision } from "../../packages/go-content-mapper/dist/compiler/analyze.js";
import { sourceStampReader } from "../../packages/go-content-mapper/dist/compiler/sources.js";
import { compileSignature } from "../../packages/go-content-mapper/dist/types/compile.js";
import { compileValue } from "../../packages/go-content-mapper/dist/types/codec.js";
import { Path } from "../../packages/go-content-mapper/dist/types/validation.js";

import type { Sampling } from "../core/runner.ts";
import { measureBatch } from "../core/measure.ts";

export function typescript(sampling: Sampling) {
  const revision = analyzeRevision(resolve("tests/fixtures/arithmetic/math.go"));
  const { rules, signatures, dependencies } = revision.module;
  const results: Record<string, number[]> = {};
  function measure(name: string, batch: number, operation: () => unknown) {
    results["ts." + name + ".ns"] = measureBatch(sampling, batch, operation);
  }

  const signature = signatures.find((s) => s.name === "Add");
  assert.ok(signature, "arithmetic fixture must export Add");
  const add = compileSignature(signature, rules);
  assert.deepEqual(add.encode([2, 3]), { arg0: 2, arg1: 3 });
  measure("add.encode", 10000, () => add.encode([2, 3]));

  const row = compileValue(
    {
      kind: "slice",
      element: {
        kind: "struct",
        fields: [
          { name: "count", value: { kind: "int32" } },
          { name: "name", value: { kind: "string" } },
        ],
      },
    },
    rules,
  );
  const rows = Array.from({ length: 256 }, (_, count) => ({ count, name: "row" + count }));
  const encoded = row.encode(rows, new Path(rules.maxDepth));
  assert.deepEqual(row.decode(encoded, new Path(rules.maxDepth)), rows);
  measure("rows256.encode", 50, () => row.encode(rows, new Path(rules.maxDepth)));
  measure("rows256.decode", 25, () => row.decode(encoded, new Path(rules.maxDepth)));

  const bytes = compileValue({ kind: "bytes" }, rules);
  const buffer = new Uint8Array(65536);
  assert.notEqual(bytes.encode(buffer, new Path(rules.maxDepth)), buffer);
  measure("bytes64KiB.encode", 50, () => bytes.encode(buffer, new Path(rules.maxDepth)));

  const read = sourceStampReader(revision.file, dependencies);
  assert.equal(read(), revision.stamp);
  measure("stamp", 10, read);
  return results;
}
