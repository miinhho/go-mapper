import type { Readable, Writable } from "node:stream";

export function writeMessage(stream: Writable, message: unknown) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`);
  stream.write(Buffer.concat([header, body]));
}

export function readMessages(stream: Readable, receive: (message: unknown) => void) {
  let pending = Buffer.alloc(0);
  stream.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length !== 0) {
      const headerEnd = pending.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        return;
      }

      const header = pending.toString("ascii", 0, headerEnd);
      const length = /^Content-Length:\s*(\d+)\s*$/im.exec(header);
      if (!length) {
        throw new Error("Missing Content-Length");
      }

      const bodyStart = headerEnd + 4;
      const bodyEnd = bodyStart + Number(length[1]);
      if (pending.length < bodyEnd) {
        return;
      }
      receive(JSON.parse(pending.toString("utf8", bodyStart, bodyEnd)));
      pending = pending.subarray(bodyEnd);
    }
  });
}
