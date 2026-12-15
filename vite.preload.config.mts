import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    {
      name: "catkit:reload-preload-on-change",
      configResolved(config) {
        if (!config.build.watch) return;
        // Forge sends a full reload even for the initial preload build. Vite buffers
        // it until the first window connects, throwing away the page as it boots.
        const forge = config.plugins.find(
          (plugin) => plugin.name === "@electron-forge/plugin-vite:hot-restart",
        );
        const reload = forge?.closeBundle;
        if (!forge || typeof reload !== "function") return;
        let initial = true;
        forge.closeBundle = function (...args) {
          if (!initial) return reload.call(this, ...args);
          initial = false;
        };
      },
    },
  ],
  resolve: {
    alias: {
      "@shared": path.resolve(root, "src/shared"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        format: "cjs",
        inlineDynamicImports: true,
        entryFileNames: "preload.cjs",
      },
    },
  },
});
