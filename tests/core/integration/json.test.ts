import { expect, test } from "vitest";
import { consumer } from "../../support/consumer.js";

test("worker preserves raw JSON bytes, exact numbers and custom JSON values", async () => {
  const { put, tsc, dev } = await consumer();
  await put(
    "src/json.go",
    `package example

import "encoding/json"

type Document = json.RawMessage
type Payload struct { source string }
func (v *Payload) MarshalJSON() ([]byte, error) { return []byte(v.source), nil }
func (v *Payload) UnmarshalJSON(data []byte) error { v.source = string(data); return nil }

func Echo(docs []Document, n json.Number, p Payload) ([]Document, json.Number, Payload) {
 return docs, n, p
}
func Keys(m map[json.Number]string) map[json.Number]string { return m }
func InvalidNumber() json.Number { return "01" }
func InvalidDocument() Document { return Document("invalid") }
func Plain(data []byte, text string) ([]byte, string) { return data, text }
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import { Echo, Keys, InvalidDocument, InvalidNumber, Plain } from "./json.go";

const bytes = (source: string) => new TextEncoder().encode(source);
const raw = bytes(' { "x": 1.00, "x": 9007199254740993 } ');
assert.deepEqual(await Keys({ "1e2": "yes" }), { "1e2": "yes" });
await assert.rejects(Keys({ "01": "no" }), /invalid JSON number/);
const docs = [null, bytes("null"), raw];
const number = "-9007199254740993.00e+9000";
const payload = '[1.00, "한글"]';
const result: [(Uint8Array | null)[] | null, string, string] = await Echo(docs, number, payload);
assert.deepEqual(result, [docs, number, payload]);
await assert.rejects(Echo([bytes("")], number, payload), /invalid UTF-8 JSON/);
await assert.rejects(Echo(docs, "01", payload), /invalid JSON number/);
await assert.rejects(Echo(docs, number, "{"), /invalid UTF-8 JSON/);
await assert.rejects(InvalidNumber(), /invalid JSON number/);
await assert.rejects(InvalidDocument(), /invalid UTF-8 JSON/);
assert.deepEqual(await Plain(bytes("not JSON"), "01"), [bytes("not JSON"), "01"]);
assert.deepEqual(await Echo(null, "-0", "null"), [null, "-0", "null"]);
console.log("ok");
`,
  );
  tsc();
  expect(dev()).toBe("ok");
});
