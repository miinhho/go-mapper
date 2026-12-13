import type { Report } from "../core/report.ts";
import { options, stageOptions } from "../core/runner.ts";

interface Suite {
  options?: Report["options"];
  run(): Promise<Report["samples"]>;
}

const standard = {
  go: { run: async () => (await import("./go.ts")).runGo("go") },
  scheduling: { run: async () => (await import("./go.ts")).runGo("scheduling") },
  ts: { run: async () => (await import("./typescript.ts")).typescript(options) },
  integration: {
    options: { stageRounds: stageOptions.rounds, stageWarmup: stageOptions.warmup },
    run: async () => (await import("../integration/run.ts")).integration(options, stageOptions),
  },
  groups: { run: async () => (await import("./groups.ts")).groups(options) },
} satisfies Record<string, Suite>;

// IPC traces require a separate native build, so neither replay mode runs in all.
export function selectSuites(name: string): Suite[] {
  if (name === "all") {
    return Object.values(standard);
  }
  if (name === "ipc" || name === "ipc-trace") {
    return [
      {
        options: { ...stageOptions },
        run: async () => (await import("../ipc/run.ts")).ipc(name === "ipc-trace", stageOptions),
      },
    ];
  }
  if (!Object.hasOwn(standard, name)) {
    throw new Error("Unknown suite " + name);
  }
  return [standard[name as keyof typeof standard]];
}
