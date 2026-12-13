import type { Readable, Writable } from "node:stream";

export function writeMessage(stream: Writable, message: unknown) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`);
  stream.write(Buffer.concat([header, body]));
}

function contentLength(header: string) {
  const match = /^Content-Length:[ \t]*(\d+)[ \t]*\r?$/im.exec(header);
  if (!match) {
    throw new Error("Missing Content-Length");
  }

  const length = Number(match[1]);
  if (!Number.isSafeInteger(length) || length === 0) {
    throw new Error("Invalid Content-Length");
  }

  return length;
}

export function readMessages(stream: Readable, receive: (message: unknown) => void) {
  let header: Buffer = Buffer.alloc(0);
  let remaining = 0;
  const parts: Buffer[] = [];

  stream.on("data", (chunk: Buffer) => {
    while (chunk.length) {
      if (!remaining) {
        if (header.length) {
          chunk = Buffer.concat([header, chunk]);
          header = Buffer.alloc(0);
        }

        const end = chunk.indexOf("\r\n\r\n");
        if (end === -1) {
          header = chunk;
          return;
        }

        remaining = contentLength(chunk.toString("ascii", 0, end));
        chunk = chunk.subarray(end + 4);
      }

      // Retain fragments until the entire UTF-8 body is available.
      if (chunk.length < remaining) {
        parts.push(chunk);
        remaining -= chunk.length;
        return;
      }

      const tail = chunk.subarray(0, remaining);
      const body = parts.length ? Buffer.concat([...parts, tail]) : tail;
      chunk = chunk.subarray(remaining);
      remaining = 0;
      parts.length = 0;
      receive(JSON.parse(body.toString("utf8")));
    }
  });
}
