import { expect, test } from "vitest";
import { consumer } from "../../support/consumer.js";

test("void, error-only and variadic calls work in development and prebuilt workers", async () => {
  const { put, tsc, dev, build, run } = await consumer();
  await put(
    "src/tasks.go",
    `package tasks
import "errors"
var n int32
func Set(value int32){n=value}
func Get() int32{return n}
func Check(value int32) error {
 if value!=n{return errors.New("wrong value")}
 return nil
}
func Sum(base int32, items ...int32) int32 {
 if items==nil{return -1}
 for _,item:=range items {base+=item}
 return base
}
func Bytes(items ...byte) []byte {return items}
func Echo(args ...[]string) [][]string {return args}
`,
  );
  await put(
    "src/main.ts",
    `import {Set,Get,Check,Sum,Bytes,Echo} from "./tasks.go";
const v:void=await Set(42);
const ok:void=await Check(42);
if(await Promise.resolve({}).then(Get)!==42)throw Error("wrong callback result");
await Promise.all([42].map(Check));
if(v!==undefined||ok!==undefined)throw Error("expected undefined");
await Check(40).then(()=>{throw Error("expected rejection")}, e=>{if(e.message!=="wrong value")throw e});
if(await Sum(0)!==-1||await Sum(1,2,3)!==6)throw Error("wrong sum");
if((await Bytes(0,255))![1]!==255 || await Bytes()!==null) throw Error("incorrect byte tail");
if((await Echo(null,["hello"]))![1]![0]!=="hello")throw Error("nested slice");
if(false){
 // @ts-expect-error direct calls still use the declared parameters
 await Get({});
 // @ts-expect-error missing required parameter
 await Sum();
 // @ts-expect-error invalid rest element
 await Sum(1,"two");
 // @ts-expect-error void is not a numeric result
 const wrong:number=await Set(1);
}
console.log("ok");`,
  );
  tsc();
  expect(dev()).toBe("ok");
  build();
  expect(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"])).toBe("ok");
});
