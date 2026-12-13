import assert from "node:assert/strict";
import { resolve } from "node:path";
import { analyzeRevision } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { sourceStampReader } from "../packages/go-content-mapper/dist/compiler/sources.js";
import { compileSignature } from "../packages/go-content-mapper/dist/types/compile.js";
import { compileValue } from "../packages/go-content-mapper/dist/types/codec.js";
import { Path } from "../packages/go-content-mapper/dist/types/validation.js";

export function typescript({ rounds, warmup }: { rounds: number; warmup: number }) {
  const revision = analyzeRevision(resolve("tests/fixtures/arithmetic/math.go"));
  const { rules, signatures, dependencies } = revision.module;
  const results: Record<string, number[]> = {};
  function measure(name: string, batch: number, operation: () => unknown) {
    const samples: number[] = [];
    for (let round = -warmup; round < rounds; round++) {
      const started = process.hrtime.bigint();
      for (let i = 0; i < batch; i++) {
        operation();
      }
      const ns = Number(process.hrtime.bigint() - started) / batch;
      if (round >= 0) {
        samples.push(ns);
      }
    }
    results["ts." + name + ".ns"] = samples;
  }

  const add = compileSignature(
    signatures.find((s) => s.name === "Add")!,
    rules,
  );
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
  const encoded = row.encode(rows, new Path());
  assert.deepEqual(row.decode(encoded, new Path()), rows);
  measure("rows256.encode", 50, () => row.encode(rows, new Path()));
  measure("rows256.decode", 25, () => row.decode(encoded, new Path()));

  const bytes = compileValue({ kind: "bytes" }, rules);
  const buffer = new Uint8Array(65536);
  assert.notEqual(bytes.encode(buffer, new Path()), buffer);
  measure("bytes64KiB.encode", 50, () => bytes.encode(buffer, new Path()));

  const read = sourceStampReader(revision.file, dependencies);
  assert.equal(read(), revision.stamp);
  measure("stamp", 10, read);
  return results;
}
