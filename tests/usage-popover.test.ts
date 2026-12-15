import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let server: ViteDevServer;

before(async () => {
  server = await createServer({
    root,
    configFile: false,
    logLevel: "error",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: {
      alias: {
        "@shared": path.join(root, "src/shared"),
        "@": path.join(root, "src/renderer"),
      },
    },
  });
});

after(async () => {
  await server?.close();
});

test("clears close together label only the first, and every clear far enough its own", async () => {
  const { labelledClears } = (await server.ssrLoadModule("/src/renderer/usage-popover.tsx")) as {
    labelledClears: (
      clears: number[],
      coords: Array<[number, number]>,
      count: number,
    ) => Set<number>;
  };
  // 100 steps across 252 px: about 2.5 px a step.
  const coords = Array.from({ length: 100 }, (_, index): [number, number] => [index * 2.55, 0]);
  // Four clears within ten steps share one label.
  assert.deepEqual([...labelledClears([10, 13, 16, 19], coords, 100)], [10]);
  // Far apart, each has room.
  assert.deepEqual([...labelledClears([10, 40, 70], coords, 100)], [10, 40, 70]);
  // Near the right edge labels print leftwards, and still don't overlap.
  assert.deepEqual([...labelledClears([40, 85, 90, 97], coords, 100)], [40, 85]);
});
