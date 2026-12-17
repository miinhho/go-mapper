// Reverse channel contract shared with internal/runtime/protocol. The high byte of
// the first little-endian word is the operation kind or reply status.
export const Kind = {
  Invoke: 1,
  Next: 2,
  CloseIterator: 3,
  YieldItem: 4,
  InvokeWithError: 5,
  NextWithError: 6,
  InvalidListenerResult: 7,
} as const;

export const Status = { OK: 0, UserError: 1, End: 2, FatalError: 3 } as const;
export type Status = (typeof Status)[keyof typeof Status];

const listenerBit = 2 ** 52;
export function targetID(sequence: number, listener: boolean) {
  if (sequence >= listenerBit) {
    throw new Error("Callback ID exhausted");
  }
  return listener ? sequence + listenerBit : sequence;
}

export function isListener(target: number) {
  return target >= listenerBit;
}

export interface Operation {
  id: number;
  kind: (typeof Kind)[keyof typeof Kind];
  target: number;
  iteration: number;
  data: Buffer;
}

export function decodeOperation(frame: Buffer): Operation {
  if (frame.length < 24) {
    throw new Error("Invalid worker operation");
  }
  const kind = frame[7];
  const id = Number(frame.readBigUInt64LE() & 0x00ff_ffff_ffff_ffffn);
  const target = Number(frame.readBigUInt64LE(8));
  const iteration = Number(frame.readBigUInt64LE(16));
  if (
    kind < Kind.Invoke ||
    kind > Kind.InvalidListenerResult ||
    !id ||
    !Number.isSafeInteger(id) ||
    !target ||
    !Number.isSafeInteger(target) ||
    !Number.isSafeInteger(iteration)
  ) {
    throw new Error("Invalid worker operation");
  }
  return { id, kind: kind as Operation["kind"], target, iteration, data: frame.subarray(24) };
}

export interface Reply {
  id: number;
  target: number;
  status: Status;
  frame: Buffer;
}

export const replyHeaderSize = 8;

export function encodeReply(
  { id, target }: Pick<Operation, "id" | "target">,
  status: Status,
  data?: Uint8Array,
): Reply {
  const frame = Buffer.allocUnsafe(replyHeaderSize + (data?.length ?? 0));
  frame.writeBigUInt64LE(BigInt(id));
  frame[7] = status;
  if (data) {
    frame.set(data, replyHeaderSize);
  }
  return { id, target, status, frame };
}
