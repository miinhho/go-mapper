import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GenericContainer } from "testcontainers";
import { beforeAll, onTestFinished } from "vitest";
import { buildProject } from "../../../packages/go-content-mapper/dist/build/project.js";
import { npm, root, runNode } from "../../support/process.js";

const standard = "node:24.22.1-trixie-slim";
export const full = process.env.CONTAINER_PROFILE !== "core";

// Build on the host, then ship only the installed app to an offline Node image.
async function buildImage(base: string, ubuntu: boolean) {
  const dir = await mkdtemp(join(tmpdir(), "mapper-image-"));
  try {
    const src = join(dir, "src");
    const dist = join(dir, "dist");
    const fixtures = join(root, "tests/containers/fixtures");
    await cp(fixtures, src, { recursive: true, dereference: true });
    await mkdir(dist);
    await cp(src, dist, { recursive: true, filter: (file) => !file.endsWith(".go") });
    const project = join(dir, "tsconfig.json");
    await writeFile(
      project,
      JSON.stringify({ compilerOptions: { allowJs: true, rootDir: "src", outDir: "dist" } }),
    );
    await writeFile(join(dir, "go.mod"), "module example.org/probe\n\ngo 1.26.0\n");
    await writeFile(join(dir, "package.json"), JSON.stringify({ private: true, type: "module" }));
    await buildProject({ project });
    const archives = ["mapper", "platform"].map((name) => join(root, "tools/release", name + ".tgz"));
    const result = runNode(
      [
        npm,
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--prefer-offline",
        "--include=optional",
        ...archives,
      ],
      { cwd: dir },
    );
    if (result.status !== 0) {
      throw new Error(result.stdout + result.stderr);
    }
    await writeFile(
      join(dir, "Dockerfile"),
      [
        "FROM " + base + " AS nodebase",
        ...(ubuntu
          ? ["FROM ubuntu:26.04", "COPY --from=nodebase /usr/local/bin/node /usr/local/bin/node"]
          : []),
        "WORKDIR /app",
        "COPY dist ./dist",
        "COPY node_modules ./node_modules",
        "COPY package.json .",
        "USER 1000:1000",
        'CMD ["sleep","infinity"]',
      ].join("\n"),
    );
    const name = "localhost/go-mapper:" + randomUUID();
    await GenericContainer.fromDockerfile(dir).withPlatform("linux/amd64").build(name);
    return name;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Testcontainers has no setters for Docker's read-only root, init or PID limit.
class Runtime extends GenericContainer {
  constructor(image: string, pids: number) {
    super(image);
    this.hostConfig.ReadonlyRootfs = true;
    this.hostConfig.Init = true;
    this.hostConfig.PidsLimit = pids;
  }
}
export function runtime(base = standard, ubuntu = false) {
  let image: string;
  beforeAll(async () => {
    image = await buildImage(base, ubuntu);
  }, 300_000);
  return async (
    scenario: string,
    {
      shm = 64,
      pids = 256,
      cpu = 2,
      memory = 1,
      nofile = 1024,
      env = {},
    }: {
      shm?: number;
      pids?: number;
      cpu?: number;
      memory?: number;
      nofile?: number;
      env?: Record<string, string>;
    } = {},
  ) => {
    console.log(scenario, JSON.stringify({ base, ubuntu, shm, pids, cpu, memory, nofile, env }));
    const container = await new Runtime(image, pids)
      .withNetworkMode("none")
      .withTmpFs({ "/tmp": "rw,mode=1777" })
      .withResourcesQuota({ cpu, memory })
      .withUlimits({ nofile: { soft: nofile, hard: nofile } })
      .withSharedMemorySize(shm * 1024 * 1024)
      .withEnvironment({ ...env, EXPECTED_SHM: String(shm) })
      .start();
    onTestFinished(() => container.stop({ timeout: 1 }).then(() => {}));
    const { exitCode, stdout, stderr } = await container.exec([
      "timeout",
      "-k",
      "5",
      "270",
      "node",
      "--expose-gc",
      "--import",
      "go-content-mapper/prebuilt",
      "dist/" + scenario + ".mjs",
    ]);
    if (exitCode !== 0) {
      throw new Error(scenario + " exited with " + exitCode + "\n" + stderr + stdout);
    }
    console.log(scenario, stdout.trim());
    return stdout.trim();
  };
}
