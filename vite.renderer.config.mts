import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "catkit:dependency-source-maps",
      apply: "serve",
      transform(code, id) {
        const env = this.environment;
        if (env.mode !== "dev" || !env.depsOptimizer?.isOptimizedDepFile(id)) return;
        // Vite already serves the prebundled dependencies' .map files. Let DevTools
        // request them when needed instead of inlining 19 MB in the opening scripts.
        const file = path.basename(id.split("?")[0]!);
        return { code: `${code}\n//# sourceMappingURL=${file}.map`, map: { mappings: "" } };
      },
    },
  ],
  // Generated folders the renderer never imports. Chromium writes caches into the
  // development data directory continuously, and Eve keeps a file per stream chunk in
  // .eve (a million files after a big pack), which ran the watcher out of heap.
  server: {
    // Start transforming the renderer and its imports while Forge builds main and preload.
    warmup: { clientFiles: ["./src/renderer/main.tsx"] },
    watch: { ignored: ["**/.catkit-data/**", "**/.eve/**", "**/.output/**", "**/out/**"] },
  },
  optimizeDeps: {
    include: ["scheduler"],
  },
  resolve: {
    // Resolve pnpm junctions to their store paths so transitive dependencies
    // remain available when Forge enables preserveSymlinks by default.
    preserveSymlinks: false,
    alias: {
      "@": path.resolve(root, "src/renderer"),
      "@shared": path.resolve(root, "src/shared"),
    },
  },
});
