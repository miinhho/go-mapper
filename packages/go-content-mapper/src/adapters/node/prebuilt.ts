import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const requireModule = createRequire(import.meta.url);
type Registration = { root: string; bindings: Map<string, string> };
const registrations = new Map<string, Registration>();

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

    const manifest = join(root, ".go", "manifest.json");
    if (existsSync(manifest)) {
      const { format, hashes } = JSON.parse(readFileSync(manifest, "utf8"));
      const path = join(root, ".go", "register.mjs");
      if (
        format !== "go-content-mapper/2" ||
        !existsSync(path) ||
        hashes?.["register.mjs"] !== createHash("sha256").update(readFileSync(path)).digest("hex")
      ) {
        throw new Error("Invalid Go registration at " + manifest + ". Rebuild with go-mapper build.");
      }

      const bindings: Map<string, string> = requireModule(path).default;
      const result = { root, bindings };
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
      const binding = app.bindings.get(JSON.stringify([importer, specifier]));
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
