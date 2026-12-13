import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GenericContainer, type StartedTestContainer } from "testcontainers";

const archives = ["mapper", "platform"].map((name) => ({
  source: realpathSync(fileURLToPath(new URL("../../tools/release/" + name + ".tgz", import.meta.url))),
  target: "/app/" + name + ".tgz",
}));

export function runtime(sizeMiB: number) {
  return new GenericContainer("node:24.22.1-trixie-slim")
    .withPlatform("linux/amd64")
    .withWorkingDir("/app")
    .withCommand(["sleep", "infinity"])
    .withSharedMemorySize(sizeMiB * 1024 * 1024)
    .withCopyFilesToContainer(archives)
    .withCopyContentToContainer([
      {
        target: "/app/package.json",
        content: JSON.stringify({
          private: true,
          type: "module",
          dependencies: { "go-content-mapper": "file:mapper.tgz" },
          optionalDependencies: { "@go-content-mapper/linux-x64": "file:platform.tgz" },
        }),
      },
    ]);
}

export async function execute(container: StartedTestContainer, command: string[]) {
  const { output, exitCode } = await container.exec(command);
  if (exitCode !== 0) {
    throw new Error(`${command.join(" ")} exited with ${exitCode}\n${output}`);
  }
  return output.trim();
}

export async function runInRuntime(image: GenericContainer, command: string[]) {
  const container = await image.start();
  try {
    await execute(container, [
      "npm",
      "install",
      "--include=optional",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ]);
    return await execute(container, command);
  } finally {
    await container.stop();
  }
}
