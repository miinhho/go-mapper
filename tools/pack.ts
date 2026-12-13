import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { npm } from "./npm.ts";
import { architectures, buildAnalyzer, platforms } from "./platforms.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "packages/go-content-mapper");
const release = join(root, "dist/npm");
const archives = join(release, "archives");
const main = join(release, "go-content-mapper");
const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
const repository = { type: "git", url: "git+https://github.com/miinhho/go-mapper.git" };

function pack(directory: string, metadata: object) {
  writeFileSync(join(directory, "package.json"), JSON.stringify({ ...metadata, repository }, null, 2) + "\n");
  copyFileSync(join(root, "LICENSE"), join(directory, "LICENSE"));
  npm(directory, ["pack", "--silent", "--ignore-scripts", "--pack-destination", archives]);
}

if (process.platform === "win32") {
  console.warn(
    "Windows packages are for local verification only. Pack on Ubuntu to preserve Unix executable modes.",
  );
}

// Build from the same portable sources that ship with the mapper. No platform
// packages or unpublished dependency versions enter the development workspace.
rmSync(release, { recursive: true, force: true, maxRetries: 3 });
mkdirSync(archives, { recursive: true });
const stagedGo = join(source, "dist/go");
cpSync(join(source, "dist"), join(main, "dist"), {
  recursive: true,
  filter: (file) =>
    file !== join(source, "dist/LICENSE") &&
    (dirname(file) !== stagedGo || ["cmd", "internal", "go.mod", "go.sum"].includes(basename(file))),
});
copyFileSync(join(root, "README.md"), join(main, "README.md"));

const optionalDependencies: Record<string, string> = {};
for (const platform of platforms) {
  for (const arch of architectures) {
    const target = platform + "-" + arch;
    const directory = join(release, target);
    const name = "@" + manifest.name + "/" + target;
    const file = buildAnalyzer(join(main, "dist/go"), directory, platform, arch);
    pack(directory, {
      name,
      version: manifest.version,
      license: manifest.license,
      os: [platform],
      cpu: [arch],
      files: [file],
      publishConfig: { access: "public" },
    });
    optionalDependencies[name] = manifest.version;
  }
}

delete manifest.scripts;
pack(main, { ...manifest, optionalDependencies });
