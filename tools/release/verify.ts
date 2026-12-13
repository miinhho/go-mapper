import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const source = JSON.parse(
  readFileSync(new URL("../../packages/go-content-mapper/package.json", import.meta.url), "utf8"),
);
const host = `@${source.name}/${process.platform}-${process.arch}`;
const analyzerFile = process.platform === "win32" ? "analyzer.exe" : "analyzer";
const library = {
  linux: "libgomapper_ipc.so",
  darwin: "libgomapper_ipc.dylib",
  win32: "gomapper_ipc.dll",
};
const workspace = "./node_modules/go-content-mapper/dist/compiler/workspace.js";

function archive(file: string, name: string) {
  const nameOnDisk = file + ".tgz";
  const path = fileURLToPath(new URL("./" + nameOnDisk, import.meta.url));
  // GNU tar treats a Windows drive prefix as a remote host.
  const options = { cwd: dirname(path), encoding: "utf8" } as const;
  const metadata = JSON.parse(execFileSync("tar", ["-xOzf", nameOnDisk, "package/package.json"], options));
  assert.equal(metadata.name, name);
  assert.equal(metadata.version, source.version);
  assert.equal(metadata.license, "MIT");
  const files = execFileSync("tar", ["-tzf", nameOnDisk], options).trim().split(/\r?\n/);
  assert.ok(files.includes("package/LICENSE"), file);
  return { url: pathToFileURL(path).href, metadata, files };
}

function platformArchive() {
  const { url, metadata, files } = archive("platform", host);
  assert.deepEqual(metadata.os, [process.platform]);
  assert.deepEqual(metadata.cpu, [process.arch]);
  assert.deepEqual(metadata.libc, process.platform === "linux" ? ["glibc"] : undefined);
  assert.ok(process.platform in library);
  assert.deepEqual(
    files.sort(),
    [
      "package/LICENSE",
      "package/bin/" + analyzerFile,
      "package/iceoryx2/LICENSE-MIT",
      "package/iceoryx2/NOTICE.md",
      "package/native/include/go_mapper/ipc.h",
      "package/native/" + library[process.platform as keyof typeof library],
      "package/native/mapper.node",
      "package/node-addon-api/LICENSE.md",
      "package/package.json",
    ].sort(),
  );
  return url;
}

function mapperArchive() {
  const { url, metadata, files } = archive("mapper", source.name);
  assert.deepEqual(metadata.optionalDependencies, {
    [`@${source.name}/linux-x64`]: source.version,
    [`@${source.name}/darwin-arm64`]: source.version,
    [`@${source.name}/win32-x64`]: source.version,
  });
  assert.deepEqual(metadata.exports, source.exports);
  assert.deepEqual(metadata.typescript, source.typescript);
  assert.deepEqual(
    files.filter((file) => file.startsWith("package/dist/go/internal/worker/trace")),
    ["package/dist/go/internal/worker/trace_disabled.go"],
  );
  for (const file of files) {
    assert.match(
      file,
      /^package\/(?:LICENSE|README\.md|package\.json|dist\/.+\.(?:js|d\.ts|go|tmpl|mod|sum))$/,
    );
  }
  for (const entry of [
    "dist/platform/binding.js",
    "dist/platform/platform.js",
    ...Object.values<string>(metadata.exports),
    metadata.bin["go-mapper"],
    metadata.typescript.contentMapper.exec[1],
  ]) {
    assert.ok(files.includes("package/" + entry.replace(/^\.\//, "")), entry);
  }
  return url;
}

async function verify(directory: string) {
  const app = {
    private: true,
    dependencies: { [source.name]: mapperArchive() },
    optionalDependencies: { [host]: platformArchive() },
  };
  writeFileSync(join(directory, "package.json"), JSON.stringify(app));
  const flags = ["--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"];
  const env = { ...process.env, GOWORK: "off" };
  function npm(...args: string[]) {
    if (process.platform === "win32") {
      // npm.cmd cannot be executed directly by execFileSync.
      const cli = process.env.npm_execpath;
      assert.ok(cli, "Set npm_execpath to npm-cli.js on Windows");
      execFileSync(process.execPath, [cli, ...args, ...flags], { cwd: directory, env });
      return;
    }
    execFileSync("npm", [...args, ...flags], { cwd: directory, env });
  }
  npm("install", "--include=optional");
  const readme = readFileSync(join(directory, "node_modules", source.name, "README.md"), "utf8");
  for (const [, link] of readme.matchAll(/\]\(([^)]+)\)/g)) {
    assert.ok(link === "LICENSE" || link.startsWith("https://"), "Unresolved package link " + link);
  }
  const installed = createRequire(join(directory, "package.json"));
  assert.equal(typeof installed(host + "/native/mapper.node").open, "function");

  // Resolve the packaged analyzer, then run it without Go on PATH.
  const probe = `import { analyzer } from "${workspace}"; process.stdout.write(analyzer());`;
  const resolved = execFileSync(process.execPath, ["--input-type=module", "-e", probe], {
    cwd: directory,
    env,
    encoding: "utf8",
  });
  const expected = join(directory, "node_modules", host, "bin", analyzerFile);
  assert.equal(realpathSync(resolved), realpathSync(expected));
  execFileSync(resolved, ["--editor"], {
    cwd: directory,
    env: { ...env, PATH: "" },
    input: "",
    timeout: 10000,
  });

  // A real call checks the Node addon, cgo headers, linker flags and service startup.
  const file = join(directory, "example.go");
  writeFileSync(join(directory, "go.mod"), "module example.org/verify\n\ngo 1.26.0\n");
  writeFileSync(file, "package example\nfunc Echo(n int32) int32 { return n }\n");
  writeFileSync(
    join(directory, "entry.mjs"),
    'import { Echo } from "./example.go"; console.log(await Echo(42));\n',
  );
  // A consumer's build tags must never activate the repository's benchmark probe.
  for (const goFlag of ["", "-tags=gomapperbench"]) {
    const result = execFileSync(process.execPath, ["--import", "go-content-mapper/register", "entry.mjs"], {
      cwd: directory,
      env: {
        ...env,
        GOFLAGS: [process.env.GOFLAGS, goFlag].filter(Boolean).join(" "),
        GO_MAPPER_BENCH_TRACE: directory,
      },
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(result.trim(), "42");
    assert.equal(existsSync(join(directory, "go.txt")), false);
  }

  // This runner only has one local archive. The release job exercises npm ci
  // with all three archives, including the unpublished foreign platforms.
  npm("install", "--omit=optional", "--package-lock=false");
  assert.equal(existsSync(expected), false);
  const { analyzer } = await import(pathToFileURL(join(directory, workspace)).href);
  const fallback = execFileSync(analyzer(), [], {
    cwd: directory,
    input: JSON.stringify({ file }),
    env,
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.deepEqual(JSON.parse(fallback).names, ["Echo"]);
}

// Exercise the installed cgo include and library flags under a path containing spaces.
const directory = mkdtempSync(join(tmpdir(), "go mapper pack "));
try {
  await verify(directory);
  console.log("Verified package contents, native execution and analyzer fallback for " + host);
} finally {
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
}
