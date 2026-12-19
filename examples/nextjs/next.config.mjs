import { fileURLToPath } from "node:url";
import { withGoMapper } from "go-content-mapper/next";

export default withGoMapper({
  output: process.env.NEXT_STANDALONE === "1" ? "standalone" : undefined,
  outputFileTracingRoot: fileURLToPath(new URL(".", import.meta.url)),
});
