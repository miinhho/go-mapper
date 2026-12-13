import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";
import { host, release, source } from "./packages.ts";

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

test("npm can select the native package for this host and it includes its notices", () => {
  const { manifest, files } = archive("platform.tgz");
  expect(manifest).toMatchObject({
    name: host,
    version: source.version,
    publishConfig: { access: "public", tag: "beta" },
    license: "MIT",
    os: [process.platform],
    cpu: [process.arch],
  });
  expect(manifest.libc).toEqual(process.platform === "linux" ? ["glibc"] : undefined);

  expect(files).toEqual(
    expect.arrayContaining([
      "LICENSE",
      "iceoryx2/LICENSE-MIT",
      "iceoryx2/NOTICE.md",
      "node-addon-api/LICENSE.md",
    ]),
  );
});

test("the common mapper declares matching optional dependencies and ships no binaries", () => {
  const { manifest, files } = archive("mapper.tgz");
  expect(manifest).toMatchObject({ name: source.name, version: source.version, license: "MIT" });
  expect(manifest.publishConfig).toMatchObject({ access: "public", tag: "beta" });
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
    ...Object.values<string>(manifest.exports),
    manifest.bin["go-mapper"],
    manifest.typescript.contentMapper.exec[1],
  ];
  for (const entry of entries) {
    expect(files).toContain(entry.replace(/^\.\//, ""));
  }
  const native = files.filter((path) =>
    /^(?:dist\/go\/bin|dist\/native)\/|\.(?:node|exe|so|dll|dylib)$/.test(path),
  );
  expect(native).toEqual([]);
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
