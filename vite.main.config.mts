import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@shared": path.resolve(root, "src/shared"),
    },
  },
  build: {
    lib: {
      // Backups, restores and releases run in worker.cjs, on a thread beside the window's.
      entry: { main: "src/main/main.ts", worker: "src/engine/worker.ts" },
      formats: ["cjs"],
      fileName: (_format, name) => `${name}.cjs`,
    },
    rollupOptions: {
      external: ["electron"],
      output: { chunkFileNames: "[name].cjs" },
    },
  },
});
