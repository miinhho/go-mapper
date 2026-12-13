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

interface Message {
  id: number;
  code: number;
  data: Buffer;
}

function fixture() {
  const requests: Message[] = [];
  const responses: Message[] = [];
  const queue = {
    send: vi.fn((id: number, code: number, data: Uint8Array) => {
      requests.push({ id, code, data: Buffer.from(data) });
    }),
    receive: vi.fn(() => {
      const response = responses.shift();
      if (!response) {
        throw new Error("Empty queue");
      }
      return response;
    }),
  };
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
    queue,
    socket,
    failure,
  );
  // Method zero has the same code as a successful echo response.
  const echo = (value: Uint8Array, signal = new AbortController().signal) => send("Echo", { value }, signal);
  const ack = (...messages: Message[]) => {
    responses.push(...messages);
    socket.emit("data", Buffer.alloc(messages.length));
  };
  return { echo, ack, sent, requests, queue, socket, failure };
}

test("cancelled calls retain capacity through coalesced out-of-order replies", async () => {
  const { echo, ack, sent, requests } = fixture();
  const first = new AbortController();
  const pending = echo(Buffer.of(0), first.signal);
  const others = Array.from({ length: 15 }, (_, i) => echo(Buffer.of(i + 1)));
  const queued = new AbortController();
  const skipped = echo(Buffer.of(16), queued.signal);
  const last = echo(Buffer.of(17));
  const id = requests[0].id;
  queued.abort();
  first.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(skipped).rejects.toMatchObject({ name: "AbortError" });
  expect(sent).toHaveLength(17);
  expect(sent[16][0]).toBe(0x80);
  expect(sent[16].readUInt32LE(1)).toBe(id);

  ack(requests[2], requests[1]);
  expect(sent[17]).toEqual(Buffer.of(0));
  expect(requests).toHaveLength(17);
  ack(requests[0], requests[16], ...requests.slice(3, 16));
  await expect(last).resolves.toEqual(Buffer.of(17));
  await expect(Promise.all(others)).resolves.toEqual(Array.from({ length: 15 }, (_, i) => Buffer.of(i + 1)));
});

test("malformed replies fail all callers without replaying queued work", async () => {
  const { echo, ack, sent, failure } = fixture();
  const pending = Array.from({ length: 272 }, () => echo(Buffer.of(1)));
  await expect(echo(Buffer.of(2))).rejects.toThrow("queue full");
  ack({ id: 0, code: 0, data: Buffer.alloc(0) });
  const results = await Promise.allSettled(pending);
  expect(results.every((result) => result.status === "rejected")).toBe(true);
  await expect(echo(Buffer.of(3))).rejects.toThrow("Invalid shared worker response");
  expect(failure).toHaveBeenCalledTimes(1);
  expect(sent).toHaveLength(16);
});

test("worker errors reject one request, native queue failures end the session", async () => {
  const { echo, ack, requests, queue, failure } = fixture();
  const first = echo(Buffer.of(1));
  const second = echo(Buffer.of(2));
  ack({ ...requests[0], code: 1, data: Buffer.from("Go error") }, requests[1]);
  await expect(first).rejects.toThrow("Go error");
  await expect(second).resolves.toEqual(Buffer.of(2));
  expect(failure).not.toHaveBeenCalled();

  queue.send.mockImplementationOnce(() => {
    throw new Error("Queue closed");
  });
  await expect(echo(Buffer.of(3))).rejects.toThrow("Queue closed");
  expect(failure).toHaveBeenCalledTimes(1);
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
