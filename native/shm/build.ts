import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const bin = dirname(process.execPath);
const prefix = process.platform === "win32" ? bin : resolve(bin, "../lib");
const gyp = [
  process.env.npm_config_node_gyp,
  join(prefix, "node_modules/npm/node_modules/node-gyp/bin/node-gyp.js"),
  join(prefix, "node_modules/node-gyp/bin/node-gyp.js"),
  "/usr/share/nodejs/node-gyp/bin/node-gyp.js",
].find((path) => path && existsSync(path));

if (!gyp) {
  throw new Error("Install node-gyp or set npm_config_node_gyp to its node-gyp.js entry point");
}

const cwd = resolve(import.meta.dirname, "../../.go-mapper/native");
mkdirSync(cwd, { recursive: true });
for (const file of ["binding.gyp", "shm.cc"]) {
  copyFileSync(join(import.meta.dirname, file), join(cwd, file));
}

execFileSync(process.execPath, [gyp, "rebuild"], { cwd, stdio: "inherit" });
copyFileSync(join(cwd, "build/Release/shm.node"), join(cwd, "shm.node"));
