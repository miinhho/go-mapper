const src = "^packages/go-content-mapper/src/";

// A trailing slash allows a directory. Other names are individual entry points.
function source(name) {
  return src + name + (name.endsWith("/") ? "" : "\\.ts$");
}

function boundary(owner, imports = [], packages = []) {
  const paths = [owner, ...imports].map(source);
  for (const name of packages) {
    paths.push("(^|/)node_modules/" + name + "/");
  }
  return { from: { path: source(owner) }, to: { path: paths } };
}

module.exports = {
  options: {
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "node", "default"],
    },
  },
  forbidden: [
    { name: "unresolved", severity: "error", from: {}, to: { couldNotResolve: true } },
    {
      name: "no-direct-worker-build-in-adapters",
      severity: "error",
      from: { path: source("adapters/") },
      to: { path: source("compiler/worker-build") },
    },
  ],
  allowedSeverity: "error",
  allowed: [
    { from: {}, to: { dependencyTypes: ["core"] } },
    {
      from: { path: source("platform/platform") },
      to: { path: "^packages/go-content-mapper/package\\.json$" },
    },
    boundary("index", ["runtime/options"]),
    boundary("contract", ["types/"]),
    boundary("platform/"),
    boundary("types/", [], ["@bufbuild/protobuf"]),
    boundary("runtime/", ["contract", "settings", "platform/", "types/"], ["@bufbuild/protobuf"]),
    boundary("project/", ["settings"]),
    boundary("binding/", ["contract"]),
    boundary("compiler/", ["contract", "platform/"]),
    boundary("content-mapper/", ["contract", "compiler/workspace"], ["typescript"]),
    boundary("worker-build/", ["binding/", "compiler/", "contract", "digest", "settings"]),
    boundary("publication/", ["digest"]),
    boundary(
      "build/",
      ["digest", "prebuilt", "project/", "publication/", "worker-build/"],
      ["es-module-lexer", "get-tsconfig"],
    ),
    boundary("development/", ["compiler/", "settings", "runtime/"]),

    // The prebuilt loader runs without a compiler or development session.
    boundary("adapters/node/prebuilt", ["digest", "prebuilt"]),
    {
      from: { path: source("adapters/node/"), pathNot: source("adapters/node/prebuilt") },
      to: {
        path: ["adapters/node/", "binding/", "compiler/", "contract", "development/", "project/"].map(source),
        pathNot: source("adapters/node/prebuilt"),
      },
    },
    boundary("adapters/manifest", ["contract", "runtime/prebuilt", "settings"]),
    boundary(
      "adapters/rspack/",
      [
        "adapters/manifest",
        "binding/",
        "compiler/analyze",
        "development/",
        "digest",
        "platform/",
        "project/",
        "settings",
        "worker-build/",
      ],
      ["@rspack/core"],
    ),
    boundary("adapters/esbuild", ["digest", "platform/", "project/", "worker-build/"], ["esbuild"]),
    boundary("adapters/nuxt-runtime", ["compiler/analyze", "development/", "project/"]),
    boundary("adapters/server-bundle", ["binding/", "compiler/", "platform/", "project/", "worker-build/"]),
    boundary(
      "adapters/nuxt",
      ["binding/module-source", "compiler/analyze", "adapters/server-bundle"],
      ["vite", "rollup"],
    ),
    boundary("adapters/turbopack-loader", [
      "adapters/next/assets",
      "adapters/next/production",
      "adapters/next/session",
      "binding/",
      "compiler/analyze",
    ]),
    boundary(
      "adapters/next/",
      [
        "binding/",
        "compiler/",
        "contract",
        "development/",
        "digest",
        "platform/",
        "project/",
        "publication/",
        "adapters/manifest",
        "runtime/prebuilt",
        "settings",
        "worker-build/",
      ],
      ["next"],
    ),
    boundary(
      "adapters/vite/",
      ["adapters/server-bundle", "binding/", "compiler/analyze", "development/", "project/"],
      ["vite"],
    ),
    boundary("bundle/", ["adapters/esbuild", "publication/"], ["esbuild"]),
    boundary("cli/index", ["build/", "adapters/next/build"]),
    boundary("cli/bundle", ["bundle/"]),
  ],
};
