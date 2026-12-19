import { PassThrough } from "node:stream";
import { expect, test } from "vitest";
import {
  readMessages,
  writeMessage,
} from "../../../packages/go-content-mapper/src/content-mapper/framing.js";

test("mapper frames preserve split UTF-8 characters and adjacent messages", () => {
  const output = new PassThrough();
  const frames: Buffer[] = [];
  output.on("data", (frame: Buffer) => frames.push(frame));
  const messages = [{ text: "한글🚀" }, { id: 2 }, { id: 3 }];
  for (const message of messages) {
    writeMessage(output, message);
  }

  const bytes = Buffer.concat(frames);
  const input = new PassThrough();
  const received: unknown[] = [];
  readMessages(input, (message) => received.push(message));

  const split = bytes.indexOf("🚀") + 2;
  for (const byte of bytes.subarray(0, split)) {
    input.write(Buffer.of(byte));
  }
  expect(received).toEqual([]);

  input.end(bytes.subarray(split));
  expect(received).toEqual(messages);
});

test.each(["", "0", "9007199254740992"])("rejects unusable mapper body length %j", (length) => {
  const input = new PassThrough();
  readMessages(input, () => {});
  expect(() => input.write("Content-Length: " + length + "\r\n\r\n")).toThrow("Content-Length");
});
