import { expect, test } from "vitest";
import { consumer } from "../../support/consumer.js";

test("packed declarations preserve Go numeric results while accepting primitives", async () => {
  const { put, tsc, dev } = await consumer();
  await put(
    "src/values.go",
    `package values
type Count = uint16
type UserID int64
func User(id UserID) UserID { return id }
type Sample struct {
 A int8
 B int16
 C Count
 D uint32
 E uint64
 F uint
 G float32
 H float64
 I []int8
}
func Echo(s Sample) Sample { return s }
func Add(a,b int32) int32 {return a+b}
func Large(n uint64) uint64 {return n}
func Octet(n byte) byte {return n}
func Point(n rune) rune {return n}
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import { Add, Echo, Large, Octet, Point, User, type Sample } from "./values.go";
import {int32,uint8,type uint16,type uint64,type int8,type float32} from "go-content-mapper/types";
export const inferred = await Add(10,20);
const n: int32 = inferred;
const primitive: number = n;
const b: uint8 = await Octet(255);
const r: int32 = await Point(65);
const high: uint64 = await Large(18446744073709551615n);
export const id = await User(9007199254740993n);
assert.equal(id,9007199254740993n);
await assert.rejects(User(1n<<63n),{name:"TypeError",message:/argument 1/});
assert.equal(await User(-1n),-1n);
const input:Sample={A:-128,B:-32768,C:65535,D:4294967295,E:high,F:1n,G:0.1,H:-0,I:[127]};
const out=await Echo(input);
const sample:Sample=out;
const count:uint16=out.C;
const first:int8=out.I![0];
const f:float32=out.G;
const again=await Echo(out);
if(false){
 // @ts-expect-error arithmetic produces a plain number
 const next: int32 = n+1;
 // @ts-expect-error distinct numeric brands
 const wrong: uint8 = n;
 // @ts-expect-error plain input has no brand
 const unverified: uint16 = input.C;
 // @ts-expect-error unsafe number input
 await Large(9007199254740993);
 // @ts-expect-error wrong nested primitive
 await Echo({...input,I:[1n]});
}
if (again.A!==-128 || again.B!==-32768 || count!==65535 || out.D!==4294967295 || out.E!==18446744073709551615n || out.F!==1n || first!==127 || f!==Math.fround(0.1) || !Object.is(out.H,-0)) throw Error("lost numeric value");
if(int32(30)!==n || b!==uint8(255) || r!==65) throw Error("incorrect aliases");
for (const call of [Octet(-1),Large(1n<<64n),Echo({...input,I:[128]})]){
 await assert.rejects(call,{name:"TypeError",message:/argument 1/});
}
console.log("ok");`,
  );
  tsc("--declaration", "--emitDeclarationOnly");
  await put(
    "dist/check.mts",
    `import { inferred, id } from "./main.js";
import type { int32, int64, uint8 } from "go-content-mapper/types";
const count: int32 = inferred;
const user: int64 = id;
// @ts-expect-error the inferred result retains its specific Go brand
const wrong: uint8 = inferred;`,
  );
  tsc("--ignoreConfig", "--strict", "--module", "nodenext", "--noEmit", "dist/check.mts");
  expect(dev()).toBe("ok");
});
