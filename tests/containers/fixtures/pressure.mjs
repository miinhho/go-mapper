import assert from "node:assert/strict";
import { writeFileSync, unlinkSync, readdirSync, statfsSync } from "node:fs";
import { api, mib, used } from "./api.mjs";
const fs = statfsSync("/dev/shm");
const capacity = fs.blocks * fs.bsize;
assert.equal(used(), 0);
const limited = capacity === 64 * mib;
const direction = process.env.DIRECTION;
if (limited && direction === "forward") {
  const file = "/dev/shm/pressure";
  writeFileSync(file, new Uint8Array(capacity));
  await assert.rejects(api.PID(), { code: "GM_SHM_FULL" });
  unlinkSync(file);
  process.env.TEST_FILL_SHM = "1";
  await assert.rejects(api.PID(), { code: "GM_SHM_FULL", stage: "ipc.open" });
  delete process.env.TEST_FILL_SHM;
  unlinkSync(file);
  assert.deepEqual(
    readdirSync("/dev/shm").filter((name) => !name.endsWith(".global_mgmt")),
    [],
  );
}
const pid = await api.PID();
const payload = new Uint8Array(65 * mib);
async function* rows(data = payload) {
  yield data;
}
const samples = {};
const replyError = { code: "GM_ERROR", message: "Cannot send callback reply" };
const forwardError = { code: "GM_SHM_FULL" };
const transfers = {
  forward: [
    ["request", () => api.Echo(payload), payload, forwardError],
    ["reply", () => api.LargeReply(), payload, forwardError],
  ],
  callback: [
    [
      "callback",
      () => api.Send(payload.length, (value) => assert.deepEqual(value, payload)),
      undefined,
      /publish callback/,
    ],
  ],
  return: [["return", () => api.ReceiveLarge(() => payload), payload.length, replyError]],
  input: [["input", () => api.Read(rows()), payload.length, replyError]],
};
for (const [name, invoke, expected, error] of transfers[direction]) {
  if (limited) {
    await assert.rejects(invoke(), error);
  } else {
    assert.deepEqual(await invoke(), expected);
  }
  assert.equal(await api.PID(), pid);
  samples[name] = used();
  global.gc();
}
if (direction === "forward") {
  const reusable = new Uint8Array(24 * mib);
  for (let i = 0; i < 2; i++) {
    reusable.fill(i + 1);
    assert.deepEqual(await api.Echo(reusable), reusable);
  }
} else {
  const small = Uint8Array.of(17);
  let delivered = false;
  await api.Send(1, (value) => {
    assert.equal(value.length, 1);
    delivered = true;
  });
  assert(delivered);
  assert.equal(await api.ReceiveLarge(() => small), 1);
  assert.equal(await api.Read(rows(small)), 1);
  assert.equal(await api.PID(), pid);
}

console.log(JSON.stringify({ capacity, samples, pid }));
