import type { Agent } from "node:http";
import type { DescMethodUnary } from "@bufbuild/protobuf";
import type { Signature, Value, ValueType, WorkerModule } from "../contract.js";
import { prepareArgument } from "./values.js";
import type { WorkerClient } from "./worker-process.js";

export async function connectClient(
  module: WorkerModule,
  baseUrl: string,
  agent: Agent,
  authorization: string,
): Promise<WorkerClient> {
  const { ConnectError } = await import("@connectrpc/connect");
  const { createConnectTransport } = await import("@connectrpc/connect-node");
  const { createFileRegistry, fromBinary } = await import("@bufbuild/protobuf");
  const { FileDescriptorProtoSchema } = await import("@bufbuild/protobuf/wkt");
  const descriptor = fromBinary(FileDescriptorProtoSchema, Buffer.from(module.schema, "base64"));
  const service = createFileRegistry(descriptor, () => undefined).getService("gomapper.Worker");
  if (!service) throw new Error("Missing Go worker service");
  const transport = createConnectTransport({
    httpVersion: "1.1",
    baseUrl,
    nodeOptions: { agent },
    useBinaryFormat: true,
    acceptCompression: [],
  });
  const methods = new Map(module.signatures.map((signature, i) => [signature.name, service.methods[i]]));
  return async (signature, args, signal) => {
    const method = methods.get(signature.name);
    if (method?.methodKind !== "unary") throw new Error("Missing unary Go method " + signature.name);
    const input = Object.fromEntries(
      args.map((value, i) => [`arg${i}`, encodeProto(signature.params[i], value)]),
    );
    try {
      const { message } = await transport.unary(
        method as DescMethodUnary,
        signal,
        undefined,
        { authorization },
        input,
      );
      return decodeResult(signature.result, present(message, "value"));
    } catch (error) {
      if (error instanceof ConnectError) throw new Error(error.rawMessage, { cause: error });
      throw error;
    }
  };
}

// Proto2 scalar defaults may be inherited. Only an explicitly present value
// distinguishes a pointer to zero or an empty buffer from nil.
function present(message: object, key: string): unknown {
  return Object.hasOwn(message, key) ? (message as Record<string, unknown>)[key] : undefined;
}

function nullable(type: ValueType) {
  return type.kind === "map" || type.kind === "pointer" || type.kind === "slice" || type.kind === "bytes";
}

function encodeProto(type: ValueType, value: Value): unknown {
  if (value === null) return undefined;
  switch (type.kind) {
    case "pointer":
      return encodeProto(type.element, value);
    case "map":
      return {
        values: Object.entries(value as Record<string, Value>).map(([key, item]) => ({
          field0: encodeProto(type.element, item),
          field1: key,
        })),
      };
    case "array":
    case "slice": {
      const items = value as Value[];
      if (nullable(type.element))
        return { values: items.map((item) => ({ field0: encodeProto(type.element, item) })) };
      return {
        values:
          type.element.kind === "struct" || type.element.kind === "array"
            ? items.map((item) => encodeProto(type.element, item))
            : items,
      };
    }
    case "struct": {
      const fields = value as Record<string, Value>;
      return Object.fromEntries(
        (type.fields ?? []).map(({ name, value: member }, i) => [
          `field${i}`,
          encodeProto(member, fields[name]),
        ]),
      );
    }
    default:
      return value;
  }
}

export function decodeResult(type: ValueType, value: unknown): Value;
export function decodeResult(type: Signature["result"], value: unknown): Value | undefined;
export function decodeResult(type: Signature["result"], value: unknown): Value | undefined {
  if (type.kind === "void") return undefined;
  if (value === undefined && nullable(type)) return null;
  switch (type.kind) {
    case "pointer":
      return decodeResult(type.element, value);
    case "map":
    case "array":
    case "slice": {
      if (
        value === null ||
        typeof value !== "object" ||
        !("values" in value) ||
        !Array.isArray(value.values)
      ) {
        throw new TypeError("Invalid slice returned by Go worker");
      }
      if (type.kind === "map")
        return Object.fromEntries(
          value.values.map((entry) => [entry.field1, decodeResult(type.element, present(entry, "field0"))]),
        );
      if (type.kind === "array" && value.values.length !== type.length)
        throw new TypeError("Invalid array length returned by Go worker");
      return value.values.map((item) =>
        decodeResult(type.element, nullable(type.element) ? present(item, "field0") : item),
      );
    }
    case "struct": {
      if (value === null || typeof value !== "object")
        throw new TypeError("Invalid structure returned by Go worker");
      const fields = value as Record<string, unknown>;
      return Object.fromEntries(
        (type.fields ?? []).map(({ name, value: member }, i) => [
          name,
          decodeResult(member, present(fields, "field" + i)),
        ]),
      );
    }
    default:
      return prepareArgument(type, value, "Go worker result");
  }
}
