import { Socket } from "node:net";
import { create, toBinary } from "@bufbuild/protobuf";
import { FieldDescriptorProto_Type, FileDescriptorProtoSchema } from "@bufbuild/protobuf/wkt";
import { expect, test, vi } from "vitest";
import { sharedClient } from "../../packages/go-content-mapper/dist/runtime/shared-client.js";

const descriptor = create(FileDescriptorProtoSchema, {
  name: "echo.proto",
  package: "gomapper",
  syntax: "proto2",
  messageType: [
    {
      name: "Data",
      field: [{ name: "value", number: 1, type: FieldDescriptorProto_Type.BYTES }],
    },
  ],
  service: [
    {
      name: "Worker",
      method: [{ name: "Call0", inputType: ".gomapper.Data", outputType: ".gomapper.Data" }],
    },
  ],
});

function fixture() {
  const memory = Buffer.alloc(16 * (16 + (1 << 20)));
  const socket = new Socket();
  const sent: Buffer[] = [];
  vi.spyOn(socket, "write").mockImplementation((chunk) => {
    sent.push(Buffer.from(chunk));
    return true;
  });
  const failure = vi.fn();
  const send = sharedClient(
    {
      schema: Buffer.from(toBinary(FileDescriptorProtoSchema, descriptor)).toString("base64"),
      signatures: [{ name: "Echo", params: [{ kind: "bytes" }], result: { kind: "bytes" } }],
      rules: { nullable: [], scalars: {} },
    },
    {
      write: (offset, data) => memory.set(data, offset),
      read: (offset, size) => Buffer.from(memory.subarray(offset, offset + size)),
    },
    socket,
    failure,
  );
  // Method zero has the same wire header as a successful echo response.
  const echo = (value: Uint8Array, signal = new AbortController().signal) => send("Echo", { value }, signal);
  const ack = (...slots: number[]) => socket.emit("data", Buffer.from(slots));
  return { echo, ack, sent, memory, socket, failure };
}

test("shared slots are quarantined through cancellation and coalesced out-of-order replies", async () => {
  const { echo, ack, sent, memory } = fixture();
  const first = new AbortController();
  const pending = echo(Buffer.of(0), first.signal);
  const others = Array.from({ length: 15 }, (_, i) => echo(Buffer.of(i + 1)));
  const queued = new AbortController();
  const skipped = echo(Buffer.of(16), queued.signal);
  const last = echo(Buffer.of(17));
  const id = memory.readUInt32LE();
  queued.abort();
  first.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(skipped).rejects.toMatchObject({ name: "AbortError" });
  expect(sent).toHaveLength(17);
  expect(sent[16][0]).toBe(0x80);
  expect(sent[16].readUInt32LE(1)).toBe(id);

  ack(2, 1);
  expect(sent[17]).toEqual(Buffer.of(1));
  ack(0, 1, ...Array.from({ length: 13 }, (_, i) => i + 3));
  memory.fill(0);
  await expect(last).resolves.toEqual(Buffer.of(17));
  await expect(Promise.all(others)).resolves.toEqual(Array.from({ length: 15 }, (_, i) => Buffer.of(i + 1)));
});

test("malformed replies fail all callers without replaying queued work", async () => {
  const { echo, ack, sent, memory, failure } = fixture();
  const pending = Array.from({ length: 272 }, () => echo(Buffer.of(1)));
  await expect(echo(Buffer.of(2))).rejects.toThrow("queue full");
  memory.writeUInt32LE(0);
  ack(0);
  const results = await Promise.allSettled(pending);
  expect(results.every((result) => result.status === "rejected")).toBe(true);
  await expect(echo(Buffer.of(3))).rejects.toThrow("Invalid shared worker response");
  expect(failure).toHaveBeenCalledTimes(1);
  expect(sent).toHaveLength(16);
});

test("shared payload and queue byte limits are independent of call count", async () => {
  const { echo, socket } = fixture();
  await expect(echo(Buffer.alloc(1 << 20))).rejects.toThrow("exceeds 1 MiB");
  const payload = Buffer.alloc((1 << 20) - 4);
  const pending = Array.from({ length: 32 }, (_, i) => echo(i < 16 ? Buffer.of(i) : payload));
  await expect(echo(Buffer.of(1))).rejects.toThrow("queue full");
  socket.emit("close");
  const results = await Promise.allSettled(pending);
  expect(results.every((result) => result.status === "rejected")).toBe(true);
});
