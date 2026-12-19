import type { LoaderContext } from "@rspack/core";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { developmentSource, moduleSource } from "../../binding/module-source.js";
import { analyzeBundle } from "../../compiler/analyze.js";
import { digest } from "../../digest.js";
import { projectSettings } from "../../project/settings.js";
import { prebuiltMetadata } from "../../worker-build/index.js";

export interface Options {
  session?: string;
  manifest?: string;
}

export default function load(this: LoaderContext<Options>) {
  const { session, manifest } = this.getOptions();
  const settings = projectSettings(this.rootContext);
  if (settings.manifest) {
    this.addDependency(settings.manifest);
  }
  const revision = analyzeBundle(this.resourcePath);
  const { file, module, stamp } = revision;
  for (const path of module.watchFiles) {
    this.addDependency(path);
  }
  for (const path of module.watchDirs) {
    this.addContextDependency(path);
  }
  if (!module.names.length) {
    return moduleSource(module);
  }
  const defaults = JSON.stringify(settings.worker);
  if (session) {
    // Resolve outside the bundle so reloads in one server share the same development session.
    const runtime = JSON.stringify(fileURLToPath(new URL("./development.js", import.meta.url)));
    const imports = `import { createRequire } from "node:module";
const bind = createRequire(${runtime})(${runtime}).binding(${JSON.stringify(session)}, ${defaults});`;
    return developmentSource(module, { file }, stamp, { imports });
  }

  const key = digest(relative(this.rootContext, file) + "\0" + stamp);
  this._module.buildInfo.goMapper = { key, revision };
  const runtime = fileURLToPath(new URL("../manifest.js", import.meta.url));
  const path = manifest ? JSON.stringify(manifest) : '__dirname + "/go/manifest.json"';
  return moduleSource(module, {
    imports: `import { bindFromManifest } from ${JSON.stringify(runtime)};`,
    expression: `bindFromManifest(${path}, ${JSON.stringify(key)}, ${prebuiltMetadata(module)}, ${defaults})`,
  });
}
