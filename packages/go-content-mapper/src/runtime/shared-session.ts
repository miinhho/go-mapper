import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import type { WorkerModule } from "../contract.js";
import { sharedClient } from "./shared-client.js";

interface NativeQueue {
  open(name: string): unknown;
  send(handle: unknown, id: number, code: number, data: Uint8Array): void;
  receive(handle: unknown): { id: number; code: number; data: Buffer };
  close(handle: unknown): void;
}

export interface SharedOptions {
  addon: string;
  module: WorkerModule;
}

export async function prepareShared({ addon, module }: SharedOptions, directory: string, token: string) {
  if (!isAbsolute(addon)) {
    throw new Error("GO_MAPPER_SHM_ADDON must be an absolute path");
  }
  const api: NativeQueue = createRequire(import.meta.url)(addon);
  const name = "gomapper-" + randomBytes(24).toString("hex");
  const lib =
    process.platform === "win32"
      ? "gm_queue.dll"
      : process.platform === "darwin"
        ? "libgm_queue.dylib"
        : "libgm_queue.so";
  const pipe =
    process.platform === "win32"
      ? "\\\\.\\pipe\\gomapper-" + randomBytes(18).toString("hex")
      : join(directory, "notify.sock");
  // Avoid silent truncation by sockaddr_un on long temporary paths.
  if (process.platform !== "win32" && Buffer.byteLength(pipe) > 103) {
    throw new Error("Shared worker socket path too long. Use a shorter TMPDIR");
  }

  const handle = api.open(name);
  const queue = {
    send: (id: number, code: number, data: Uint8Array) => api.send(handle, id, code, data),
    receive: () => api.receive(handle),
  };
  const connected = Promise.withResolvers<Socket>();
  // The child can fail before readiness polling finishes.
  connected.promise.catch(() => {});
  const sockets = new Set<Socket>();
  const listener = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    function authenticate() {
      const hello: Buffer | null = socket.read(token.length);
      if (!hello) {
        return;
      }
      socket.off("readable", authenticate);
      if (!hello.equals(Buffer.from(token))) {
        socket.destroy();
        return;
      }
      listener.close();
      for (const peer of sockets) {
        if (peer !== socket) {
          peer.destroy();
        }
      }
      connected.resolve(socket);
    }
    socket.on("readable", authenticate);
  });
  let disposed = false;
  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    if (listener.listening) {
      listener.close();
    }
    for (const socket of sockets) {
      socket.destroy();
    }
    connected.reject(new Error("Shared worker stopped during handshake"));
    api.close(handle);
  }

  try {
    await new Promise<void>((resolve, reject) => {
      listener.on("error", (err) => {
        reject(err);
        connected.reject(err);
      });
      listener.listen(pipe, resolve);
    });
  } catch (error) {
    dispose();
    throw error;
  }

  async function attach(onFailure: (err: Error) => void) {
    const timer = setTimeout(() => connected.reject(new Error("Shared worker handshake timeout")), 10000);
    try {
      const socket = await connected.promise;
      if (socket.destroyed || disposed) {
        throw new Error("Shared worker closed during startup");
      }
      return sharedClient(module, queue, socket, onFailure);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    env: {
      GO_MAPPER_SHM_NAME: name,
      GO_MAPPER_SHM_LIB: join(dirname(addon), lib),
      GO_MAPPER_SHM_NOTIFY: pipe,
    },
    attach,
    dispose,
  };
}
