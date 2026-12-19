import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtempDisposable, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { node, npm, tar } from "./support/process.ts";

const layer = process.argv[2];
await using work = await mkdtempDisposable(join(tmpdir(), "mapper-install-"));
const next = layer === "next_consumer";
const nuxt = layer === "nuxt_consumer";
const directory = next || nuxt ? join(work.path, "app") : resolve("tests/installed", layer);
const manifest = join(directory, "package.json");
const cache = join(work.path, "cache");
const flags = ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--cache", cache];
await mkdir(directory, { recursive: true });

let archive: string | undefined;
if (layer === "production") {
  // npm pack skips the symlinks Bazel uses for sandbox inputs.
  const source = join(work.path, "pkg");
  await cp("packages/go-content-mapper/pkg", source, { recursive: true, dereference: true });
  archive = execFileSync(
    node,
    [npm, "pack", "--ignore-scripts", "--cache", cache, "--pack-destination", directory],
    {
      cwd: source,
      encoding: "utf8",
    },
  ).trim();
  await writeFile(manifest, JSON.stringify({ name: "fixture", private: true, type: "module" }));
  flags.push("--omit=dev", "./" + archive);
} else if (nuxt) {
  execFileSync(tar, ["-xf", resolve("tests/installed/consumer.tar"), "-C", directory]);
  flags.push("--save-dev", "nuxt@4.7.1");
} else {
  const base = next ? "consumer" : "production";
  execFileSync(tar, ["-xf", resolve("tests/installed", base + ".tar"), "-C", directory]);
  const source = next ? "examples/nextjs/package.json" : "package.json";
  const { dependencies, devDependencies } = JSON.parse(await readFile(source, "utf8"));
  const versions = { ...dependencies, ...devDependencies };
  const names = next
    ? ["next", "react", "react-dom", "@types/react", "@types/react-dom"]
    : ["typescript", "@types/node"];
  if (!next) {
    const pkg = JSON.parse(await readFile(manifest, "utf8"));
    pkg.scripts = { build: "go-mapper build" };
    await writeFile(manifest, JSON.stringify(pkg));
  }
  flags.push("--save-dev", ...names.map((name) => name + "@" + versions[name]));
}

execFileSync(node, [npm, ...flags], { cwd: directory, stdio: "inherit" });
if (archive) {
  await unlink(join(directory, archive));
}
// Bazel materializes directory inputs as symlinks. Preserve npm's relative
// bin links and executable modes in a single relocatable artifact instead.
execFileSync(tar, [
  "-cf",
  resolve("tests/installed", layer + ".tar"),
  "-C",
  directory,
  "package.json",
  "package-lock.json",
  "node_modules",
]);
