import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { npm } from "./npm.ts";
import { architectures, platforms } from "./platforms.ts";

const archives = fileURLToPath(new URL("../dist/npm/archives/", import.meta.url));
const source = JSON.parse(
  readFileSync(new URL("../packages/go-content-mapper/package.json", import.meta.url), "utf8"),
);
const main = "go-content-mapper";
const host = `@${main}/${process.platform}-${process.arch}`;
const workspace = "./node_modules/go-content-mapper/dist/compiler/workspace.js";
const installFlags = ["--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"];

function archive(name: string) {
  const filename = name.replace(/^@/, "").replace("/", "-") + "-" + source.version + ".tgz";
  const path = join(archives, filename);
  const metadata = JSON.parse(
    execFileSync("tar", ["-xOzf", path, "package/package.json"], { encoding: "utf8" }),
  );
  assert.equal(metadata.name, name, filename);
  assert.equal(metadata.version, source.version, filename);

  const files = execFileSync("tar", ["-tzf", path], { encoding: "utf8" }).trim().split(/\r?\n/);
  assert.ok(files.includes("package/LICENSE"), filename);
  return { path, metadata, files };
}

function digest(file: string) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function checkPlatforms(directory: string, optionalDependencies: Record<string, string>) {
  const local: Record<string, string> = {};
  let hostHash: string | undefined;

  for (const platform of platforms) {
    for (const arch of architectures) {
      const name = `@${main}/${platform}-${arch}`;
      const { path, metadata, files } = archive(name);
      const binary = platform === "win32" ? "analyzer.exe" : "analyzer";
      assert.deepEqual(metadata.os, [platform], name);
      assert.deepEqual(metadata.cpu, [arch], name);
      assert.deepEqual(files.sort(), ["package/LICENSE", "package/" + binary, "package/package.json"], name);

      const entry = "package/" + binary;
      const listing = execFileSync("tar", ["-tvzf", path, entry], { encoding: "utf8" });
      // npm on Windows cannot record Unix execute bits. The Ubuntu release
      // build must preserve them for each Linux and Darwin executable.
      const unixMode = process.platform !== "win32" && platform !== "win32";
      assert.match(listing, unixMode ? /^-rwxr-xr-x/ : /^-rw/, name);

      execFileSync("tar", ["-xzf", path, "-C", directory, entry]);
      const file = join(directory, entry);
      const info = execFileSync("go", ["version", "-m", file], { encoding: "utf8" });
      const settings = info.split(/\r?\n/).map((line) => line.trim());
      assert.ok(settings.includes("path\tgithub.com/miinhho/go-mapper/cmd/analyze"), name);
      assert.ok(settings.includes("build\tGOOS=" + (platform === "win32" ? "windows" : platform)), name);
      assert.ok(settings.includes("build\tGOARCH=" + (arch === "x64" ? "amd64" : arch)), name);
      assert.ok(settings.includes("build\tCGO_ENABLED=0"), name);

      if (name === host) {
        hostHash = digest(file);
      }
      local[name] = pathToFileURL(path).href;
    }
  }

  assert.deepEqual(
    optionalDependencies,
    Object.fromEntries(Object.keys(local).map((name) => [name, source.version])),
  );
  assert.ok(hostHash, "No release analyzer for " + host);
  return { local, hostHash };
}

function checkMain() {
  assert.equal(readdirSync(archives).length, 7, "Expected six analyzers and one main package");
  const { path, metadata, files } = archive(main);
  for (const file of files) {
    assert.match(
      file,
      /^package\/(?:LICENSE|README\.md|package\.json|dist\/.+\.(?:js|d\.ts|go|tmpl|mod|sum))$/,
    );
  }
  assert.deepEqual(metadata.exports, source.exports);
  assert.deepEqual(metadata.typescript, source.typescript);
  const entries = [
    ...Object.values<string>(metadata.exports),
    metadata.bin["go-mapper"],
    metadata.typescript.contentMapper.exec[1],
  ];
  for (const entry of entries) {
    assert.ok(files.includes("package/" + entry.replace(/^\.\//, "")), entry);
  }
  return { path, metadata };
}

function checkNative(directory: string, expected: string) {
  // Editor EOF exercises the native entry point without requiring the Go
  // toolchain to load a source package.
  const probe = `import { analyzer } from "${workspace}"; process.stdout.write(analyzer());`;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PATH"),
  );
  env.PATH = "";
  const resolved = execFileSync(process.execPath, ["--input-type=module", "-e", probe], {
    cwd: directory,
    env,
    encoding: "utf8",
  });
  assert.equal(realpathSync(resolved), realpathSync(expected));
  execFileSync(resolved, ["--editor"], { cwd: directory, env, input: "", timeout: 10000 });
}

async function verify(directory: string) {
  const { path, metadata } = checkMain();
  const { local, hostHash } = checkPlatforms(directory, metadata.optionalDependencies);

  // Resolve every platform locally before the release exists on the registry.
  const app = {
    private: true,
    dependencies: { [main]: pathToFileURL(path).href },
    optionalDependencies: local,
  };
  writeFileSync(join(directory, "package.json"), JSON.stringify(app));
  npm(directory, ["install", "--include=optional", ...installFlags]);

  const modules = join(directory, "node_modules");
  const expected = join(modules, host, process.platform === "win32" ? "analyzer.exe" : "analyzer");
  assert.equal(digest(expected), hostHash);
  for (const name of Object.keys(local)) {
    assert.equal(existsSync(join(modules, name)), name === host, name);
  }

  checkNative(directory, expected);

  // Without optional packages the same public tarball must build from source.
  npm(directory, ["ci", "--omit=optional", ...installFlags]);
  assert.ok(!existsSync(expected));
  const { analyzer } = await import(pathToFileURL(join(directory, workspace)).href);
  const file = join(directory, "example.go");
  writeFileSync(join(directory, "go.mod"), "module example.org/verify\n\ngo 1.26.0\n");
  writeFileSync(file, "package example\nfunc Echo(n int32) int32 { return n }\n");
  const result = execFileSync(analyzer(), [], {
    cwd: directory,
    input: JSON.stringify({ file }),
    env: { ...process.env, GOWORK: "off" },
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(result).names, ["Echo"]);
}

const directory = mkdtempSync(join(tmpdir(), "go-mapper-pack-"));
try {
  await verify(directory);
  console.log("Verified six analyzer packages, native resolution and source fallback.");
} finally {
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
}
