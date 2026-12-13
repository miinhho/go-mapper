import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";
import { analyzerFile, host, release, source } from "./packages.ts";

function archive(file: string) {
  // GNU tar treats a Windows drive prefix as a remote host.
  function tar(...args: string[]) {
    return execFileSync("tar", args, { cwd: release, encoding: "utf8" });
  }
  const manifest = JSON.parse(tar("-xOzf", file, "package/package.json"));
  const files = tar("-tzf", file)
    .trim()
    .split(/\r?\n/)
    .map((path) => path.replace(/^package\//, ""));
  return { manifest, files };
}

test("native archive matches the host and contains only its runtime and notices", () => {
  const { manifest, files } = archive("platform.tgz");
  expect(manifest).toMatchObject({
    name: host,
    version: source.version,
    license: "MIT",
    os: [process.platform],
    cpu: [process.arch],
  });
  expect(manifest.libc).toEqual(process.platform === "linux" ? ["glibc"] : undefined);

  const library: Partial<Record<NodeJS.Platform, string>> = {
    linux: "libgomapper_ipc.so",
    darwin: "libgomapper_ipc.dylib",
    win32: "gomapper_ipc.dll",
  };
  expect(files.sort()).toEqual(
    [
      "LICENSE",
      "package.json",
      "iceoryx2/LICENSE-MIT",
      "iceoryx2/NOTICE.md",
      "node-addon-api/LICENSE.md",
      "bin/" + analyzerFile,
      "native/include/go_mapper/ipc.h",
      "native/mapper.node",
      "native/" + library[process.platform],
    ].sort(),
  );
});

test("the common mapper declares matching optional dependencies and ships no binaries", () => {
  const { manifest, files } = archive("mapper.tgz");
  expect(manifest).toMatchObject({ name: source.name, version: source.version, license: "MIT" });
  expect(manifest.optionalDependencies).toEqual({
    [`@${source.name}/linux-x64`]: source.version,
    [`@${source.name}/darwin-arm64`]: source.version,
    [`@${source.name}/win32-x64`]: source.version,
  });
  expect(manifest.exports).toEqual(source.exports);
  expect(manifest.bin).toEqual(source.bin);
  expect(manifest.typescript).toEqual(source.typescript);

  const entries = [
    "LICENSE",
    "README.md",
    "dist/platform/binding.js",
    "dist/platform/platform.js",
    ...Object.values<string>(manifest.exports),
    manifest.bin["go-mapper"],
    manifest.typescript.contentMapper.exec[1],
  ];
  for (const entry of entries) {
    expect(files).toContain(entry.replace(/^\.\//, ""));
  }
  for (const file of files) {
    expect(file).toMatch(/^(?:LICENSE|README\.md|package\.json|dist\/.+\.(?:js|d\.ts|go|tmpl|mod|sum))$/);
  }
  expect(files.filter((path) => path.startsWith("dist/go/internal/worker/trace"))).toEqual([
    "dist/go/internal/worker/trace_disabled.go",
  ]);
});

test("README links resolve outside the source checkout", () => {
  const readme = execFileSync("tar", ["-xOzf", "mapper.tgz", "package/README.md"], {
    cwd: release,
    encoding: "utf8",
  });
  for (const [, link] of readme.matchAll(/\]\(([^)]+)\)/g)) {
    expect(link).toMatch(/^(?:LICENSE$|https:\/\/)/);
  }
});
