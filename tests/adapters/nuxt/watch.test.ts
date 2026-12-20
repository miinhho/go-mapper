import { join } from "node:path";
import goMapper from "go-content-mapper/nuxt";
import { watch, type Plugin } from "rollup";
import { expect, test } from "vitest";
import { watchDependencyEdits } from "../../support/rollup-watch.js";

type Nuxt = Parameters<typeof goMapper>[1];

test.each([true, false])(
  "Nitro Rollup watch recovers from a failed first Go import (dev=%s)",
  async (dev) => {
    const outputs = await watchDependencyEdits((rootDir) => {
      const plugins: Plugin[] = [];
      goMapper(
        {},
        {
          options: { rootDir, dev, vite: {} },
          hook(...[name, setup]: ["prepare:types", unknown] | Parameters<Nuxt["hook"]>) {
            if (name === "nitro:init") {
              setup({
                options: { node: true, plugins: [], typescript: { tsConfig: {} } },
                hooks: {
                  hook(_, register) {
                    register(undefined, { plugins });
                  },
                },
              });
            }
          },
        },
      );
      return watch({
        input: join(rootDir, "entry.js"),
        plugins,
        output: { dir: join(rootDir, "dist"), format: "es" },
      });
    });
    expect(outputs).toEqual(["fixed", "repaired", "updated"]);
  },
);
