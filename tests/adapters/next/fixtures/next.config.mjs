import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withGoMapper } from "go-content-mapper/next";

export default withGoMapper(async (phase, { defaultConfig }) => {
  await access(new URL("./package.json", import.meta.url));
  return {
    agentRules: false,
    distDir: defaultConfig.distDir,
    output: process.env.MAPPER_TEST_STANDARD ? undefined : "standalone",
    cleanDistDir: false,
    experimental: { turbopackFileSystemCacheForBuild: true },
    compiler: {
      async runAfterProductionCompile({ projectDir }) {
        await writeFile(join(projectDir, "hook-phase.txt"), phase);
        if (process.env.MAPPER_TEST_FAIL_HOOK) {
          throw new Error("Intentional consumer hook failure");
        }
      },
    },
  };
});
