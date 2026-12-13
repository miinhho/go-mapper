import type { Agent } from "node:http";
import type { DescMethodUnary } from "@bufbuild/protobuf";
import type { WorkerModule } from "../contract.js";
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
  if (!service) {
    throw new Error("Missing Go worker service");
  }

  const transport = createConnectTransport({
    httpVersion: "1.1",
    baseUrl,
    nodeOptions: { agent },
    useBinaryFormat: true,
    acceptCompression: [],
  });
  const methods = new Map(module.signatures.map((signature, i) => [signature.name, service.methods[i]]));
  return async (name, input, signal) => {
    const method = methods.get(name);
    if (method?.methodKind !== "unary") {
      throw new Error("Missing unary Go method " + name);
    }

    try {
      const { message } = await transport.unary(
        method as DescMethodUnary,
        signal,
        undefined,
        { authorization },
        input,
      );
      // Proto2 defaults can be inherited. Missing nullable results are Go nil.
      return Object.hasOwn(message, "value") ? (message as Record<string, unknown>).value : undefined;
    } catch (error) {
      if (error instanceof ConnectError) {
        throw new Error(error.rawMessage, { cause: error });
      }

      throw error;
    }
  };
}
