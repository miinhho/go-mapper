import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Crash, PID, Value, Wait, Waiting } from "./api.go";
import { SiblingPID } from "./helper.go";

process.env.GO_MAPPER_TEST_FAIL_START = "1";
const opening = await Promise.allSettled([PID(), PID()]);
assert.deepEqual(
  opening.map((result) => result.status),
  ["rejected", "rejected"],
);
for (const result of opening) {
  if (result.status === "rejected") {
    assert.match(String(result.reason), /Go worker stopped \(17\)/);
  }
}
delete process.env.GO_MAPPER_TEST_FAIL_START;

const first = await Promise.all([PID(), PID(), SiblingPID(), Value()]);
assert.deepEqual(first, [first[0], first[0], first[0], 30]);

const pending = Promise.allSettled([Wait()]);
while (!(await Waiting())) {
  await delay(10);
}
const stopped = /Go worker stopped \(17\)/;
await assert.rejects(Crash(), stopped);
const [outcome] = await pending;
assert.equal(outcome.status, "rejected");
assert.match(String(outcome.reason), stopped);
const restarted = await PID();
assert.notEqual(restarted, first[0]);
assert.equal(await SiblingPID(), restarted);

const helper = new URL("./helper.go", import.meta.url);
writeFileSync(helper, readFileSync(helper, "utf8").replace("return 30", "return 42"));
assert.equal(await Value(), 42);
const edited = await PID();
assert.notEqual(edited, restarted);
console.log(JSON.stringify({ first: first[0], restarted, edited, value: await Value() }));
