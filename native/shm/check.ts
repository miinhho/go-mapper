import assert from "node:assert/strict";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const shm = createRequire(import.meta.url)("../../.go-mapper/native/shm.node");
const dir = mkdtempSync(join(tmpdir(), "go mapper shm-"));
const file = join(dir, "메시지.bin");
const capacity = 16 * (16 + (1 << 20));

try {
  writeFileSync(file, "", { mode: 0o600 });
  assert.throws(() => shm.open(file), /expected size/);
  truncateSync(file, capacity);
  assert.throws(() => shm.open(file + "\0suffix"), /Invalid/);
  assert.throws(() => shm.read({}, 0, 1), /handle/);
  const sender = shm.open(file);
  const receiver = shm.open(file);
  try {
    const input = Uint8Array.of(1, 2, 3, 4).subarray(1, 3);
    shm.write(sender, capacity - 2, input);
    input.fill(0);
    const output = shm.read(receiver, capacity - 2, 2);
    shm.write(sender, capacity - 2, Buffer.of(9, 8));
    assert.deepEqual(shm.read(receiver, capacity - 2, 2), Buffer.of(9, 8));
    assert.deepEqual(output, Buffer.of(2, 3));

    assert.throws(() => shm.write(sender, 0, new Uint16Array(1)), /Uint8Array/);
    for (const invalid of [-1, NaN, Infinity, 0.5, capacity + 1, 2 ** 32]) {
      assert.throws(() => shm.read(sender, invalid, 0), /range/);
      assert.throws(() => shm.read(sender, 0, invalid), /range/);
      assert.throws(() => shm.write(sender, invalid, input), /range/);
    }
    assert.throws(() => shm.write(sender, capacity - 1, input), /range/);
    assert.throws(() => shm.read(receiver, capacity - 1, 2), /range/);
    shm.write(sender, capacity, new Uint8Array(0));
    assert.equal(shm.read(receiver, capacity, 0).length, 0);
    shm.close(receiver);
    assert.throws(() => shm.read(receiver, 0, 1), /closed/);
    assert.throws(() => shm.write(receiver, 0, input), /closed/);
    assert.deepEqual(output, Buffer.of(2, 3));
  } finally {
    shm.close(sender);
    shm.close(receiver);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
