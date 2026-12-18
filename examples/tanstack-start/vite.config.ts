import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { goModulePlugin } from "go-content-mapper/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tanstackStart(), goModulePlugin(), react()],
});
