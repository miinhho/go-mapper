import type { LoaderContext } from "@rspack/core";
import { dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { developmentSource, moduleSource } from "../../binding/module-source.js";
import { analyzeBundle } from "../../compiler/analyze.js";
import { digest } from "../../digest.js";
import { projectSettings } from "../../project/settings.js";
import { prebuiltMetadata } from "../../worker-build/index.js";

export interface Options {
  session?: string;
}

export default function load(this: LoaderContext<Options>) {
  const { session } = this.getOptions();
  const settings = projectSettings(this.rootContext);
  if (settings.manifest) {
    this.addDependency(settings.manifest);
  }
  const revision = analyzeBundle(this.resourcePath, ({ file, dependencies }) => {
    // A failed first build has no previous successful loader dependencies to watch.
    this.addContextDependency(dirname(file));
    if (dependencies) {
      for (const path of dependencies.files) {
        this.addDependency(path);
      }
      for (const path of [...dependencies.directories, ...dependencies.embedDirectories]) {
        this.addContextDependency(path);
      }
    }
  });
  const { file, module, stamp } = revision;
  for (const path of module.watchFiles) {
    this.addDependency(path);
  }
  for (const path of module.watchDirs) {
    this.addContextDependency(path);
  }
  if (session) {
    // Resolve outside the bundle so reloads in one server share the same development session.
    const runtime = JSON.stringify(fileURLToPath(new URL("./development.js", import.meta.url)));
    const imports = `import { createRequire } from "node:module";
const bind = createRequire(${runtime})(${runtime}).binding(${JSON.stringify(session)}, ${JSON.stringify(this.rootContext)});`;
    return developmentSource(module, { file }, stamp, { imports });
  }

  const key = digest(relative(this.rootContext, file) + "\0" + stamp);
  this._module.buildInfo.goMapper = { key, revision };
  if (!module.names.length) {
    return moduleSource(module);
  }
  const defaults = JSON.stringify(settings.worker);
  const runtime = fileURLToPath(new URL("../manifest.js", import.meta.url));
  const path = 'fileURLToPath(new globalThis.URL("go/manifest.json", import.meta.rspackBaseUri))';
  return moduleSource(module, {
    imports: `import { fileURLToPath } from "node:url";
import { bindFromManifest } from ${JSON.stringify(runtime)};`,
    expression: `bindFromManifest(${path}, ${JSON.stringify(key)}, ${prebuiltMetadata(module)}, ${defaults})`,
  });
}
