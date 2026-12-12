import type { Agent } from "node:http";
import type { DescMethodUnary } from "@bufbuild/protobuf";
import type { Value, ValueType, WorkerModule } from "../../contract.js";
import { decodeResult } from "../values.js";
import type { WorkerClient } from "../worker-process.js";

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
  if (!module.schema) throw new Error("Missing Go worker descriptor");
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
      return decodeResult(signature.result, "value" in message ? message.value : undefined, true);
    } catch (error) {
      if (error instanceof ConnectError) throw new Error(error.rawMessage, { cause: error });
      throw error;
    }
  };
}

function encodeProto(type: ValueType, value: Value): unknown {
  switch (type.kind) {
    case "slice": {
      if (value === null) return undefined;
      const items = value as Value[];
      return {
        values: type.element.kind === "struct" ? items.map((item) => encodeProto(type.element, item)) : items,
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
