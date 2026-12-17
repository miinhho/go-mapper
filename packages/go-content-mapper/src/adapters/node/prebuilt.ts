import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { digest } from "../../digest.js";
import { bindingKey, manifestFormat, manifestName, registrationName } from "../../prebuilt.js";

const requireModule = createRequire(import.meta.url);
type Registration = { root: string; bindings: Map<string, string> };
const registrations = new Map<string, Registration>();

function loadRegistration(root: string, manifest: string): Registration {
  const { format, hashes } = JSON.parse(readFileSync(manifest, "utf8"));
  const path = join(root, ".go", registrationName);

  if (
    format !== manifestFormat ||
    !existsSync(path) ||
    hashes?.[registrationName] !== digest(readFileSync(path))
  ) {
    throw new Error("Invalid Go registration at " + manifest + ". Rebuild with go-mapper build.");
  }

  const bindings = requireModule(path).default;
  if (!(bindings instanceof Map)) {
    throw new Error("Invalid Go bindings in " + path);
  }

  return { root, bindings };
}

// Resolve from the actual importer. A worker thread or second entry may use a
// different output directory, and an app without Go needs no registration.
function registration(directory: string): Registration | undefined {
  for (let root = directory; ; root = dirname(root)) {
    if (basename(root) === "node_modules") {
      return;
    }

    const cached = registrations.get(root);
    if (cached) {
      return cached;
    }

    const manifest = join(root, ".go", manifestName);
    if (existsSync(manifest)) {
      const result = loadRegistration(root, manifest);
      registrations.set(root, result);
      return result;
    }
    if (root === dirname(root) || existsSync(join(root, "package.json"))) {
      return;
    }
  }
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      !context.parentURL?.startsWith("file:") ||
      !/^\.\.?\//.test(specifier) ||
      !specifier.endsWith(".go")
    ) {
      return nextResolve(specifier, context);
    }

    const parent = fileURLToPath(context.parentURL);
    const app = registration(dirname(parent));
    if (app) {
      const importer = relative(app.root, parent).split(sep).join("/");
      const binding = app.bindings.get(bindingKey(importer, specifier));
      if (binding) {
        return nextResolve(pathToFileURL(join(app.root, ".go", binding)).href, context);
      }
    }

    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") {
        throw error;
      }

      throw new Error(`No prebuilt Go binding for ${specifier} from ${parent}. Run go-mapper build.`, {
        cause: error,
      });
    }
  },
});
