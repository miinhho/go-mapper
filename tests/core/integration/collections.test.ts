import { expect, test } from "vitest";
import { consumer } from "../../support/consumer.js";

test("collections retain length, key names and nulls across a packed worker", async () => {
  const { put, tsc, dev, build, run } = await consumer();
  await put(
    "src/collections.go",
    `package collections
type Row struct { ID int32 }
type TicketID int64
type Data struct {
 Bytes []byte
 Blobs [][]byte
 Tags map[string]*Row
 Scores [2]int16
 Grid [][]int32
 Pair [2]*bool
}
func Echo(d Data) Data {return d}
func Bytes(b []uint8) []byte {return b}
func IsNil(b []byte) bool {return b==nil}
func Pointer(n *int32) *int32 {return n}
func Zero(a [0]string) [0]string {return a}
func Bad(n **int32) **int32 {return n}
func Transform(rows []map[string][]byte) []map[string][]byte {return rows}
func Tickets(rows map[TicketID]map[bool]*Row) map[TicketID]map[bool]*Row {return rows}
func Names(ids map[uint64]string) map[uint64]string {return ids}
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import { Echo, Bytes, IsNil, Pointer, Zero, Bad, Transform, Tickets, Names, type Data } from "./collections.go";
import type {int16,int32} from "go-content-mapper/types";
function check(ok:boolean) {if(!ok)throw Error("check failed");}
const bytes = new Uint8Array([0,128,255]);
const input:Data = {
 Bytes:bytes, Blobs:[null,new Uint8Array(),bytes],
 Tags:{["__proto__"]:{ID:4},constructor:null,"한글":{ID:5}},
 Scores:[-32768,32767],Grid:[null,[],[0]],Pair:[false,null]
};
const result=await Echo(input);
const first:int16=result.Scores[0];
const id:int32=result.Tags!["__proto__"]!.ID;
check(id===4 && result.Tags!["constructor"]===null && result.Tags!["한글"]!.ID===5);
check(result.Bytes instanceof Uint8Array && result.Bytes[2]===255 && result.Blobs![0]===null && result.Blobs![1]!.length===0);
check(first===-32768 && result.Pair[0]===false && result.Pair[1]===null);
check(result.Grid![0]===null && result.Grid![1]!.length===0 && result.Grid![2]![0]===0);
check((await Echo({...input,Tags:null})).Tags===null);
check(Object.keys((await Echo({...input,Tags:{}})).Tags!).length===0);
check(await IsNil(null) && !(await IsNil(new Uint8Array())));
check((await Bytes(null))===null && (await Bytes(new Uint8Array()))!.length===0);
check((await Pointer(null))===null && (await Pointer(0))===0);
check((await Zero([])).length===0);
check(Bad.unsupportedGoExport.includes("unsupported"));
const maps=await Transform([null,{}, {a:null,b:new Uint8Array()}]);
check(maps![0]===null && maps![2]!.a===null && maps![2]!.b!.length===0);
const tickets = new Map([
  [-(1n << 63n), new Map([[false, null], [true, {ID: 4}]])],
  [0n, null],
]);
assert.deepEqual(await Tickets(tickets), tickets);
assert.equal(await Tickets(null), null);
assert.deepEqual(await Tickets(new Map()), new Map());
const names = new Map([[0n, ""], [(1n << 64n) - 1n, "max"]]);
assert.deepEqual(await Names(names), names);
await assert.rejects(Names(new Map([[1n << 64n, "overflow"]])), /uint64/);
// @ts-expect-error A number cannot carry every uint64 key.
await assert.rejects(Names(new Map([[1, "lossy"]])), /uint64/);
// @ts-expect-error Object keys are strings.
await assert.rejects(Names({"1": "text"}), /Map/);
// @ts-expect-error invalid fixed size
await assert.rejects(Echo({...input,Scores:[1]}),{name:"TypeError",message:/argument 1/});
// @ts-expect-error byte arrays require Uint8Array
await assert.rejects(Bytes([1]),{name:"TypeError",message:/argument 1/});
// @ts-expect-error undefined is not a Go nil pointer
await assert.rejects(Pointer(undefined),{name:"TypeError",message:/argument 1/});
console.log("ok");`,
  );
  tsc();
  expect(dev()).toBe("ok");
  build();
  expect(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"])).toBe("ok");
});
