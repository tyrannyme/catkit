import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error jsdom ships no types, and @types/jsdom isn't installed.
import { JSDOM } from "jsdom";
import { createServer, type ViteDevServer } from "vite";

/**
 * The studio's Modal in a DOM: it takes focus from what opened it, closes on Escape
 * even when focus was left outside it, and gives focus back when it closes.
 */

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let server: ViteDevServer;
let dom: { window: Window & typeof globalThis & { close(): void } };

before(async () => {
  dom = new JSDOM("<!doctype html><button id=opener>Settings</button><div id=root></div>", {
    url: "http://catkit.test/",
    pretendToBeVisual: true,
  }) as typeof dom;
  const window = dom.window;
  const globals: Record<string, unknown> = {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    ShadowRoot: window.ShadowRoot,
    getComputedStyle: window.getComputedStyle.bind(window),
    // Frames as timers: jsdom's own frames don't run under React's act here.
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      window.setTimeout(() => callback(window.performance.now()), 16),
    cancelAnimationFrame: (id: number) => window.clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
  // jsdom lays nothing out; the dialog's controls count as on screen.
  window.Element.prototype.getClientRects = function () {
    return [{ width: 1, height: 1 }] as unknown as DOMRectList;
  };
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
  dom?.window.close();
});

const wait = () => new Promise((resolve) => dom.window.setTimeout(resolve, 60));

test("a modal takes focus past its close button, closes on Escape and returns focus", async () => {
  const { act, createElement, useState } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { Modal } = (await server.ssrLoadModule("/src/renderer/modal.tsx")) as {
    Modal: (props: { label: string; onClose(): void; children?: unknown }) => null;
  };
  const document = dom.window.document;
  const opener = document.getElementById("opener")!;
  let close: () => void = () => {};
  function Harness() {
    const [open, setOpen] = useState(true);
    close = () => setOpen(false);
    return open
      ? createElement(
          Modal,
          { label: "Settings", onClose: () => setOpen(false) },
          createElement("button", { type: "button", "aria-label": "Close settings" }, "×"),
          createElement("button", { type: "button", id: "first" }, "Appearance"),
        )
      : null;
  }
  // React runs effects queued under act when act's callback ends; the dialog's focus
  // moves a frame after that.
  const step = async (action: () => void) => {
    await act(async () => action());
    await act(wait);
  };
  const reactRoot = createRoot(document.getElementById("root")!);
  opener.focus();
  await step(() => reactRoot.render(createElement(Harness)));
  assert.equal(document.activeElement?.id, "first", "focus moves past the close button");

  // Focus left on the page behind (as after a click on the opener): Escape still closes.
  opener.focus();
  await step(() =>
    opener.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  assert.equal(document.querySelector('[role="dialog"]'), null, "Escape closed it");

  // Reopened from the opener and closed by its caller, focus goes back to the opener.
  opener.focus();
  await step(() => reactRoot.render(createElement(Harness, { key: "again" })));
  assert.equal(document.activeElement?.id, "first");
  await step(() => close());
  assert.equal(document.activeElement, opener, "focus returns to the opener");
  await act(async () => reactRoot.unmount());
});
