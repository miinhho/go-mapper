import { withGoMapper } from "go-content-mapper/next";

export default withGoMapper({
  agentRules: false,
  output: process.env.NEXT_STANDALONE === "1" ? "standalone" : undefined,
});
