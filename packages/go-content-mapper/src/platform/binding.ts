import { createRequire } from "node:module";
import { join } from "node:path";

interface Reply {
  code: number;
  data: Buffer;
}

export interface NativeClient {
  send(method: number, bytes: Uint8Array): Promise<Reply>;
  stream(method: number, bytes: Uint8Array, token: object): Promise<Reply>;
  next(token: object): Promise<Reply>;
  cancel(pending: object): void;
  close(): void;
}

interface Addon {
  open(service: string): NativeClient & { connect(): Promise<void> };
}

export function openClient(directory: string, service: string) {
  const addon: Addon = createRequire(import.meta.url)(join(directory, "mapper.node"));
  return addon.open(service);
}
