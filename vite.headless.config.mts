import path from "node:path";
import { mergeConfig, type Plugin } from "vite";
import renderer from "./vite.renderer.config.mts";

/** What only a person at the studio's viewport uses, and what stands in for it on the page. */
const unused: Record<string, string> = {
  "viewport-toolbar.tsx": "export const ViewportToolbar = () => null;",
  "viewport-render-bench.ts": "export const installRenderBench = () => () => {};",
  "clip-video.ts": "export const clipVideoTimes = null, recordVideo = null;",
  "components/ui/select.tsx": `const none = () => null;
export { none as Select, none as SelectContent, none as SelectItem, none as SelectTrigger, none as SelectValue };`,
  "lib/utils.ts": `export const cn = (...names) => names.filter(Boolean).join(" ");`,
};
const viewportOnly: Plugin = {
  name: "catkit:viewport-only",
  enforce: "pre",
  load: (id) =>
    unused[path.relative(path.join(import.meta.dirname, "src/renderer"), id).replaceAll("\\", "/")],
};

/** The headless renderer's page alone: the studio's viewport without the studio. */
export default mergeConfig(renderer, {
  base: "./",
  publicDir: false,
  plugins: [viewportOnly],
  build: {
    outDir: "dist/headless",
    emptyOutDir: true,
    rolldownOptions: { input: path.join(import.meta.dirname, "headless.html") },
  },
});
