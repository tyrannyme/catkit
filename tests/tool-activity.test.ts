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

test("lookups of deferred tools read as plain steps with what they searched for", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ToolActivity } = (await server.ssrLoadModule("/src/renderer/tool-activity.tsx")) as {
    ToolActivity: (props: { tools: unknown[]; pack: unknown }) => null;
  };
  const pack = { id: "pack", models: [], references: [], captures: [] } as never;
  const search = (callId: string, subject: string, state = "done") => ({
    type: "tool" as const,
    callId,
    name: "eve__search",
    state: state as "done",
    subject,
  });
  const running = renderToStaticMarkup(
    createElement(ToolActivity, { tools: [search("a", "chat date", "working")], pack }),
  );
  assert.match(running, /Looking up tools for “chat date”/);
  const batch = renderToStaticMarkup(
    createElement(ToolActivity, {
      tools: [
        search("a", "chat date"),
        search("b", "polyhaven"),
        search("c", "save as reference"),
        { ...search("d", "x", "working"), name: "pack_context", subject: undefined },
      ],
      pack,
    }),
  );
  assert.match(batch, /3 tool lookups<small>chat date, polyhaven, save as reference<\/small>/);
  assert.doesNotMatch(batch, /eve.{1,2}search/);
});
