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
  forbidden: [{ name: "unresolved", severity: "error", from: {}, to: { couldNotResolve: true } }],
  allowedSeverity: "error",
  allowed: [
    { from: {}, to: { dependencyTypes: ["core"] } },
    {
      from: { path: source("platform/platform") },
      to: { path: "^packages/go-content-mapper/package\\.json$" },
    },
    boundary("index", ["runtime/options"]),
    boundary("contract", ["types/signature"]),
    boundary("platform/"),
    boundary("types/", [], ["@bufbuild/protobuf"]),
    boundary(
      "runtime/",
      ["contract", "settings", "platform/binding", "platform/platform", "types/compile"],
      ["@bufbuild/protobuf"],
    ),
    boundary("project/", ["settings"]),
    boundary("binding/", ["contract"]),
    boundary("compiler/", ["contract", "platform/platform"]),
    boundary("content-mapper/", ["contract", "compiler/workspace"], ["typescript"]),
    boundary("worker-build/", [
      "binding/module-source",
      "compiler/analyze",
      "compiler/worker-build",
      "compiler/workspace",
      "contract",
      "digest",
      "settings",
    ]),
    boundary("publication/", ["digest"]),
    boundary(
      "build/",
      ["digest", "prebuilt", "project/settings", "publication/assets", "worker-build/index"],
      ["es-module-lexer", "get-tsconfig"],
    ),
    boundary(
      "adapters/esbuild",
      ["digest", "platform/platform", "project/settings", "worker-build/index"],
      ["esbuild"],
    ),
    boundary("adapters/node/prebuilt", ["digest", "prebuilt"]),
    boundary("adapters/node/register", [
      "adapters/node/constants",
      "binding/module-source",
      "compiler/analyze",
    ]),
    boundary("adapters/node/binding", [
      "adapters/node/constants",
      "development/session",
      "contract",
      "project/settings",
    ]),
    boundary("development/", [
      "compiler/analyze",
      "compiler/worker-build",
      "compiler/workspace",
      "settings",
      "runtime/subscription",
      "runtime/worker-session",
    ]),
    boundary(
      "adapters/vite/",
      [
        "development/session",
        "binding/module-source",
        "compiler/analyze",
        "compiler/workspace",
        "worker-build/index",
        "project/settings",
        "platform/platform",
        "digest",
      ],
      ["vite"],
    ),
    boundary("bundle/", ["adapters/esbuild", "publication/assets"], ["esbuild"]),
    boundary("cli/index", ["build/project"]),
    boundary("cli/bundle", ["bundle/bundle"]),
  ],
};
