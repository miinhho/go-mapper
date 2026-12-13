import { randomBytes } from "node:crypto";
import { open, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import type { WorkerModule } from "../contract.js";
import { sharedClient } from "./shared-client.js";

interface Mapping {
  open(path: string): unknown;
  read(handle: unknown, offset: number, length: number): Buffer;
  write(handle: unknown, offset: number, data: Uint8Array): void;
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
  const api: Mapping = createRequire(import.meta.url)(addon);
  const path = join(directory, "session.bin");
  const pipe =
    process.platform === "win32"
      ? "\\\\.\\pipe\\gomapper-" + randomBytes(18).toString("hex")
      : join(directory, "notify.sock");
  // Avoid silent truncation by sockaddr_un on long temporary paths.
  if (process.platform !== "win32" && Buffer.byteLength(pipe) > 103) {
    throw new Error("Shared worker socket path too long. Use a shorter TMPDIR");
  }

  const file = await open(path, "wx", 0o600);
  try {
    await file.truncate(16 * (16 + 1024 * 1024));
  } finally {
    await file.close();
  }
  const handle = api.open(path);
  const memory = {
    read: (offset: number, length: number) => api.read(handle, offset, length),
    write: (offset: number, data: Uint8Array) => api.write(handle, offset, data),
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
      // Both processes hold a mapping. Remove its directory entry when the OS permits.
      await rm(path, { force: true }).catch((error: NodeJS.ErrnoException) => {
        if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(error.code ?? "")) {
          throw error;
        }
      });
      if (socket.destroyed || disposed) {
        throw new Error("Shared worker closed during startup");
      }
      return sharedClient(module, memory, socket, onFailure);
    } finally {
      clearTimeout(timer);
    }
  }

  return { env: { GO_MAPPER_SHM_DIR: directory, GO_MAPPER_SHM_NOTIFY: pipe }, attach, dispose };
}
