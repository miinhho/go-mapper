import { defaultConcurrency } from "../settings.js";
import { createRequire } from "node:module";
import { join } from "node:path";

interface Reply {
  code: number;
  data: Buffer;
}

export interface NativeClient {
  keepAlive(active: boolean): void;
  onOperation(fn: () => void): void;
  publish(data: Uint8Array): boolean;
  receive(): Buffer | undefined;
  send(method: number, bytes: Uint8Array, reentrant?: boolean): Promise<Reply>;
  cancel(pending: object): void;
  close(): void;
}

interface Addon {
  open(service: string, concurrency: number): NativeClient & { connect(): Promise<void> };
}

export function openClient(directory: string, service: string, concurrency = defaultConcurrency) {
  const addon: Addon = createRequire(import.meta.url)(join(directory, "mapper.node"));
  return addon.open(service, concurrency);
}
