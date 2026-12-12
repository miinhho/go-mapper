import { request } from "node:http";
import type { Agent } from "node:http";
import { decodeResult } from "../values.js";
import type { WorkerClient } from "../worker-process.js";

export function jsonClient(baseUrl: string, agent: Agent, authorization: string): WorkerClient {
  return async (signature, args, signal) => {
    const body = JSON.stringify(args, (_, arg: unknown) => (typeof arg === "bigint" ? arg.toString() : arg));
    const result = await new Promise<unknown>((resolve, reject) => {
      const req = request(
        `${baseUrl}/call/${encodeURIComponent(signature.name)}`,
        {
          method: "POST",
          agent,
          signal,
          headers: {
            authorization,
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
          },
        },
        (res) => {
          res.setEncoding("utf8");
          let data = "";
          res.on("data", (chunk: string) => {
            data += chunk;
          });
          res.once("error", reject);
          res.once("end", () => {
            try {
              const payload = JSON.parse(data) as { value?: unknown; error?: string };
              if (res.statusCode !== 200) throw new Error(payload.error || `HTTP ${res.statusCode}`);
              resolve(payload.value);
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.once("error", reject);
      req.end(body);
    });
    return decodeResult(signature.result, result);
  };
}
