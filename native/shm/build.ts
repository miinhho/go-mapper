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

const root =
  process.env.BOOST_ROOT ??
  (process.platform === "win32"
    ? resolve(import.meta.dirname, "../../.go-mapper/tools/boost_1_88_0")
    : "/usr/include");
if (!existsSync(join(root, "boost/interprocess/ipc/message_queue.hpp"))) {
  throw new Error("Set BOOST_ROOT to the directory containing the Boost.Interprocess headers");
}
process.env.BOOST_ROOT = root;
const cwd = resolve(import.meta.dirname, "../../.go-mapper/native");
mkdirSync(cwd, { recursive: true });
for (const file of ["binding.gyp", "shm.cc", "queue.cc", "queue.h"]) {
  copyFileSync(join(import.meta.dirname, file), join(cwd, file));
}

execFileSync(process.execPath, [gyp, "rebuild"], { cwd, stdio: "inherit" });
copyFileSync(join(cwd, "build/Release/shm.node"), join(cwd, "shm.node"));
const lib =
  process.platform === "win32"
    ? "gm_queue.dll"
    : process.platform === "darwin"
      ? "libgm_queue.dylib"
      : "libgm_queue.so";
const source = join(cwd, "build/Release", lib);
copyFileSync(existsSync(source) ? source : join(cwd, "build/Release/lib.target", lib), join(cwd, lib));
