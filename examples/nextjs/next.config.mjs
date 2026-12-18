import { PHASE_PRODUCTION_BUILD } from "next/constants.js";

export default (phase) => ({
  agentRules: false,
  // The build script runs tsc with --runExternalCode for the Go content mapper.
  typescript: { ignoreBuildErrors: true },
  serverExternalPackages: ["go-content-mapper"],
  output: process.env.NEXT_STANDALONE === "1" ? "standalone" : undefined,
  turbopack: {
    rules: {
      "*.go": {
        loaders: [{
          loader: "go-content-mapper/turbopack-loader",
          options: { prebuilt: phase === PHASE_PRODUCTION_BUILD },
        }],
        as: "*.js",
      },
    },
  },
});
