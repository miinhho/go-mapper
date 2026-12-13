import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";

test("embedded fields, instantiated records and text values survive both worker modes", async () => {
  const { put, tsc, build, dev, run } = await consumer();
  await put(
    "src/values.go",
    `package values

import (
 "database/sql"
 "math/big"
 "net/netip"
)

type Key string
type hidden struct { ID int32 }
type Excluded struct { Ignored chan int \`json:"-"\` }
type Base struct { hidden; Excluded; Active bool }
type Box[T any] struct { Value T }
type Extra struct { Code string }
type Row struct {
 Base
 *Extra
 Meta map[Key]Box[sql.Null[int32]]
 Addr netip.Addr
 Amount *big.Int
}
func Echo(row Row) Row { return row }
func Names(value Box[string]) Box[string] { return value }
func Addresses(value map[Key]netip.Addr) map[Key]netip.Addr { return value }
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import { Echo, Names, Addresses } from "./values.go";
const row = {
  ID: 7, Active: false, Extra: null, Meta: { count: { Value: { V: 42, Valid: true } } },
  Addr: "2001:0db8::1", Amount: "9007199254740993123456789"
};
const result = await Echo(row);
const second = await Echo({...row, Extra: {Code: "ok"}, Amount: null});
const names = await Names({Value: "abc"});
const addresses = await Addresses({host: "127.0.0.1"});
assert.equal(second.Amount, null);
await assert.rejects(Echo({...row,Addr:"invalid"}),/ParseAddr|invalid IP|invalid address/);
console.log(JSON.stringify([result, second.Extra, second.Amount, names.Value, addresses]));
`,
  );
  const expected = [
    {
      ID: 7,
      Active: false,
      Extra: null,
      Meta: { count: { Value: { V: 42, Valid: true } } },
      Addr: "2001:db8::1",
      Amount: "9007199254740993123456789",
    },
    { Code: "ok" },
    null,
    "abc",
    { host: "127.0.0.1" },
  ];

  tsc();
  expect(JSON.parse(dev())).toEqual(expected);
  build();
  expect(JSON.parse(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"]))).toEqual(expected);
});
