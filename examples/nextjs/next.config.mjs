export default {
  agentRules: false,
  // The build script runs tsc with --runExternalCode for the Go content mapper.
  typescript: { ignoreBuildErrors: true },
  serverExternalPackages: ["go-content-mapper"],
  turbopack: {
    rules: {
      "*.go": { loaders: ["go-content-mapper/turbopack-loader"], as: "*.js" },
    },
  },
};
