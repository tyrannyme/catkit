import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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

test("a chat model card opens its model when the studio can, and is plain otherwise", async () => {
  const { ChatModelPreview } = (await server.ssrLoadModule(
    "/src/renderer/chat-model-preview.tsx",
  )) as {
    ChatModelPreview: ComponentType<{ packId: string; model: unknown }>;
  };
  const { OpenModelContext } = (await server.ssrLoadModule(
    "/src/renderer/open-model.ts",
  )) as typeof import("../src/renderer/open-model.ts");
  const model = {
    id: "walker",
    name: "Six-legged Walker",
    references: [],
    revisions: [],
    selectedRevisionId: null,
  };
  const card = createElement(ChatModelPreview, { packId: "pack", model });
  const linked = renderToStaticMarkup(
    createElement(OpenModelContext.Provider, { value: () => {} }, card),
  );
  assert.match(linked, /^<button type="button" class="chat-model-preview"/);
  assert.match(linked, /aria-label="Open Six-legged Walker"/);
  assert.match(renderToStaticMarkup(card), /^<div class="chat-model-preview"/);
});
