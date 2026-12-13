import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const libraryName =
  process.platform === "win32"
    ? "gomapper_ipc.dll"
    : process.platform === "darwin"
      ? "libgomapper_ipc.dylib"
      : "libgomapper_ipc.so";

const platformName = "@go-content-mapper/" + process.platform + "-" + process.arch;

// Resolve lazily. Bundled applications provide an explicit native directory
// and have no mapper package metadata at runtime.
export function platformPackage(): string | undefined {
  const require = createRequire(import.meta.url);
  const manifest = require("../../package.json");
  if (manifest.optionalDependencies?.[platformName] !== manifest.version) {
    return;
  }

  let file: string;
  try {
    file = require.resolve(platformName + "/package.json");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "MODULE_NOT_FOUND") {
      return;
    }
    throw error;
  }

  const installed = require(file);
  if (installed.version !== manifest.version || installed.name !== platformName) {
    throw new Error("Go mapper native package version mismatch for " + platformName);
  }
  return dirname(file);
}

export function nativeDirectory() {
  const host = platformPackage();
  const directory = host ? join(host, "native") : fileURLToPath(new URL("../native/", import.meta.url));
  if (!existsSync(join(directory, "mapper.node")) || !existsSync(join(directory, libraryName))) {
    throw new Error("Missing native files for " + platformName + ". Install the matching optional package.");
  }

  return directory;
}

export function workerEnvironment(directory: string) {
  const key =
    process.platform === "win32"
      ? "PATH"
      : process.platform === "darwin"
        ? "DYLD_LIBRARY_PATH"
        : "LD_LIBRARY_PATH";
  const env = { ...process.env };
  const inherited = process.env[key];
  if (process.platform === "win32") {
    for (const name of Object.keys(env)) {
      if (name.toUpperCase() === key) {
        delete env[name];
      }
    }
  }
  env[key] = inherited ? directory + delimiter + inherited : directory;
  return env;
}
