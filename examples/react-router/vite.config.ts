import { reactRouter } from "@react-router/dev/vite";
import { goModulePlugin } from "go-content-mapper/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [reactRouter(), goModulePlugin()],
});
