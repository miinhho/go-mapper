import { expect, test } from "vitest";
import { consumer } from "../../support/consumer.js";

test("empty interfaces round-trip data and reject conversions without losing the worker", async () => {
  const { put, tsc, dev, build, run } = await consumer();
  await put(
    "src/dynamic.go",
    `package dynamic
import "os"
func PID() int { return os.Getpid() }
func Echo(data interface{}) any { return data }
func Parse(data map[string]any) any {
    values := data["items"].([]any)
    return map[string]any{"name": values[0].(string), "count": values[1].(float64), "other": values[2]}
}
func Bad(reason string) any {
    switch reason {
    case "overflow": return uint64(1 << 53)
    case "shared":
        var tree any = map[string]any{}
        for range 16 { tree = []any{tree, tree} }
        return tree
    case "cycle":
        result := make([]any, 1)
        result[0] = result
        return result
    default: return map[string]any{"data": []byte{1}}
    }
}
func Reader(value interface{ Read([]byte) (int, error) }) {}
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import { PID, Echo, Parse, Bad, Reader } from "./dynamic.go";
import type { DynamicValue } from "go-content-mapper/types";

const worker = await PID();
const data = { items: ["hello", 0.25, null], ["__proto__"]: [false, [], {}, -0] };
const result: DynamicValue = await Echo(data);
assert.deepStrictEqual(result, data);
assert.deepStrictEqual(await Parse(data), {name: "hello", count: 0.25, other: null});
assert.equal(await Echo(null), null);
let deep: DynamicValue = "leaf";
for (let i = 0; i < 50; i++) { deep = { child: deep }; }
assert.deepStrictEqual(await Echo(deep), deep);
assert.match(Reader.unsupportedGoExport, /unsupported Go type/);
// @ts-expect-error bigint is not part of the dynamic value contract
await assert.rejects(Echo({ value: 1n }), /argument 1/);
await assert.rejects(Echo(2 ** 53), /safe integer/);
await assert.rejects(Bad("overflow"), /safe integer/);
let tree: DynamicValue = [];
for (let i = 0; i < 16; i++) { tree = { left: tree, right: tree }; }
await assert.rejects(Echo(tree), /recursive records/);
await assert.rejects(Bad("shared"), /recursive records/);
await assert.rejects(Bad("cycle"), /levels of nesting/);
await assert.rejects(Bad("bytes"), /unsupported dynamic Go value/);
assert.equal(await Echo(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
assert.equal(await PID(), worker);
console.log("ok");`,
  );
  tsc();
  expect(dev()).toBe("ok");
  build();
  expect(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"])).toBe("ok");
});
