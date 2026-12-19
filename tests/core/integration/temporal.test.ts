import { expect, test } from "vitest";
import { consumer } from "../../support/consumer.js";

test("Go timestamps and durations preserve nanoseconds through both loaders", async () => {
  const { put, dev, build, run, tsc } = await consumer();
  await put(
    "src/clock.go",
    `package clock
import "time"
type Window struct {
    Start time.Time
    End *time.Time
    Delays []time.Duration
}
func Echo(w Window) Window { return w }
func Instant(t time.Time) time.Time { return t }
func Delay(d time.Duration) time.Duration { return d }
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import { Echo, Instant, Delay } from "./clock.go";
import type { Time, Duration } from "go-content-mapper/types";
const stamp = "2024-02-29T17:00:00.123456789+05:30";
const min = -(1n << 63n);
const max = (1n << 63n) - 1n;
const instant: Time = await Instant(stamp);
const delay: Duration = await Delay(min);
const w = await Echo({ Start: stamp, End: null, Delays: [min, max] });
const start: Time = w.Start;
const end: Time | null = w.End;
const delays: Duration[] | null = w.Delays;
if (instant !== stamp || start !== stamp || end !== null || delay !== min ||
    delays?.[0] !== min || delays[1] !== max) throw Error("precision loss");
if ((await Echo({ ...w, End: stamp })).End !== stamp) throw Error("pointer");
if (false) {
  // @ts-expect-error Date loses sub-millisecond precision
  await Instant(new Date());
  // @ts-expect-error durations require bigint
  await Delay(1);
}
await assert.rejects(Instant("2023-02-29T00:00:00Z"),/day out of range/);
await assert.rejects(Instant("2024-01-01T00:00:00.1234567890Z"),/RFC3339/);
await assert.rejects(Delay(max+1n),{name:"TypeError",message:/argument 1/});
console.log("ok");
`,
  );
  tsc();
  expect(dev()).toBe("ok");
  build();
  expect(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"])).toBe("ok");
});
