import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const shm = createRequire(import.meta.url)("../../.go-mapper/native/shm.node");
const name = "gomapper-" + randomBytes(24).toString("hex");
const maxPayload = 1 << 20;
const capacity = 16;

assert.throws(() => shm.open(name, false), /Cannot open/);
assert.throws(() => shm.open(name + "\0suffix"), /Invalid/);
assert.throws(() => shm.receive({}), /handle/);

const owner = shm.open(name);
try {
  const peer = shm.open(name, false);
  try {
    assert.throws(() => shm.receive(owner), /empty/);
    assert.throws(() => shm.receive(peer), /empty/);
    assert.throws(() => shm.send(owner, 0, 0, Buffer.alloc(0)), /Invalid/);
    assert.throws(() => shm.send(owner, 1, 2, new Uint16Array(1)), /Uint8Array/);
    assert.throws(() => shm.send(owner, 1, 2, Buffer.alloc(maxPayload + 1)), /Invalid/);

    const input = Uint8Array.of(1, 2, 3, 4).subarray(1, 3);
    for (const invalid of [-1, NaN, Infinity, 0.5, 2 ** 32]) {
      assert.throws(() => shm.send(owner, invalid, 0, input), /uint32/);
      assert.throws(() => shm.send(owner, 1, invalid, input), /uint32/);
    }

    // Fill both directions independently and keep a received Buffer across slot reuse.
    shm.send(owner, 0xffffffff, 0xffffffff, input);
    input.fill(0);
    for (let i = 1; i < capacity; i++) {
      shm.send(owner, i, 0, Buffer.of(i));
    }
    assert.throws(() => shm.send(owner, 1, 2, input), /full/);
    shm.send(peer, 1, 0, Buffer.alloc(0));
    assert.deepEqual(shm.receive(owner), { id: 1, code: 0, data: Buffer.alloc(0) });

    const first = shm.receive(peer);
    for (let i = 1; i < capacity; i++) {
      assert.deepEqual(shm.receive(peer), { id: i, code: 0, data: Buffer.of(i) });
    }
    assert.throws(() => shm.receive(peer), /empty/);

    const large = Buffer.alloc(maxPayload, 42);
    shm.send(owner, 17, 2, large);
    const request = shm.receive(peer);
    shm.send(peer, request.id, 1, request.data);
    assert.deepEqual(shm.receive(owner), { id: 17, code: 1, data: large });
    shm.close(peer);
    assert.throws(() => shm.receive(peer), /closed/);
    assert.throws(() => shm.send(peer, 1, 2, input), /closed/);
    assert.deepEqual(first, { id: 0xffffffff, code: 0xffffffff, data: Buffer.of(2, 3) });
  } finally {
    shm.close(peer);
  }
} finally {
  shm.close(owner);
}
