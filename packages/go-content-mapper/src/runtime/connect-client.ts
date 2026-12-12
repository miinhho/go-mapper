import type { Agent } from "node:http";
import type { DescMethodUnary } from "@bufbuild/protobuf";
import type { WorkerModule } from "../contract.js";
import { decodeResult, present } from "./protobuf.js";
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
  return async (signature, input, signal) => {
    const method = methods.get(signature.name);
    if (method?.methodKind !== "unary") throw new Error("Missing unary Go method " + signature.name);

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
