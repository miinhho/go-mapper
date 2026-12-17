import type { Plugin } from "vite";
import { development } from "./development.js";
import { production } from "./production.js";

/** Import Go files in Vite's Node SSR environment. */
export function goModulePlugin(): Plugin[] {
  return [
    {
      name: "go-content-mapper",
      enforce: "pre",
      load(id) {
        if (
          /\.go(?:$|\?)/.test(id) &&
          (this.environment.name !== "ssr" ||
            this.environment.config.consumer !== "server" ||
            this.environment.config.ssr.target !== "node")
        ) {
          this.error("Go imports require Vite Node SSR. Move " + id + " to a server-only module.");
        }
      },
    },
    development(),
    production(),
  ];
}
