import { createRoot } from "react-dom/client";
import type { Drawing, HeadlessPage, PageCommands, PageReply } from "@shared/headless-page.ts";
import { AgentViewport } from "./agent-viewport.tsx";
import { renderTurnaround } from "./model-turnaround.ts";
import { readPack } from "./pack-read.ts";
import { offscreenFilm, offscreenPlayground } from "./playground-runner.ts";
import { assembleShowcaseScene } from "./showcase-scene.ts";
import { installViewportHost, viewportHost } from "./viewport-host.ts";
import { isSoftwareRenderer } from "./viewport-renderer.ts";

/*
 * The studio's offscreen viewport, turnarounds and showcase scene on a page of their own,
 * for a headless browser that a Node engine drives (src/headless/). The engine serves this
 * page and the packs, and calls `run` for each command over the DevTools protocol.
 */

declare global {
  interface Window {
    catkitHeadless: HeadlessPage;
  }
}

async function read(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
  return response;
}

installViewportHost({
  getPackText: async (packId) => (await read(`packs/${packId}`)).text(),
  readAssetBytes: async (packId, path) =>
    new Uint8Array(
      await (await read(`packs/${packId}/file?path=${encodeURIComponent(path)}`)).arrayBuffer(),
    ),
  replaceScene: async (packId, expected, next, revisions) =>
    (
      await read(`packs/${packId}/scene`, {
        method: "POST",
        body: JSON.stringify({ expected, next, revisions }),
      })
    ).text(),
});

/** Whether a data URL shows the colour the probe cleared to; a lost GPU gives an empty one. */
async function showsOrange(url: string): Promise<boolean> {
  const image = await createImageBitmap(await (await fetch(url)).blob());
  const context = new OffscreenCanvas(1, 1).getContext("2d")!;
  context.drawImage(image, 0, 0);
  const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
  return red! > 250 && Math.abs(green! - 128) < 4 && blue! < 4 && alpha === 255;
}

async function probeWebGpu(): Promise<Drawing | null> {
  // As three's renderer asks for it, so this is the adapter it will get.
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 4;
    const context = canvas.getContext("webgpu") as unknown as GPUCanvasContext;
    context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
    const encoder = device.createCommandEncoder();
    encoder
      .beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: "clear",
            storeOp: "store",
            clearValue: [1, 0.5, 0, 1],
          },
        ],
      })
      .end();
    device.queue.submit([encoder.finish()]);
    if (!(await showsOrange(canvas.toDataURL()))) return null;
    const { vendor, architecture, isFallbackAdapter } = adapter.info;
    const software = isFallbackAdapter === true || isSoftwareRenderer(architecture);
    return { backend: "WebGPU", vendor, architecture, software };
  } finally {
    device.destroy();
  }
}

async function probeWebGl(): Promise<Drawing | null> {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2");
  if (!gl) return null;
  const names = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(names?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
  gl.clearColor(1, 0.5, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  if (!(await showsOrange(canvas.toDataURL()))) return null;
  return {
    backend: "WebGL2",
    vendor: name,
    architecture: "",
    software: isSoftwareRenderer(name),
  };
}

const commands: {
  [Name in keyof PageCommands]: (
    id: string,
    signal: AbortSignal,
    ...given: Parameters<PageCommands[Name]>
  ) => Promise<unknown>;
} = {
  async effects(id, signal, request) {
    const { previewEffect } = await import("./effect-preview.ts");
    const { video, result } = await previewEffect(request, signal);
    await upload(id, video, signal);
    return result;
  },
  async playground(requestId, signal, input) {
    const handle = offscreenPlayground();
    if (!handle) throw new Error("The playground is not ready.");
    return handle({ ...input, requestId }, signal);
  },
  async turnaround(id, signal, packId, modelId, revisionId) {
    const { models } = await readPack(packId);
    const revision = models
      .find((model) => model.id === modelId)
      ?.revisions.find((item) => item.id === revisionId);
    if (!revision) throw new Error("The model or its version no longer exists.");
    const png = await renderTurnaround(await viewportHost().readAssetBytes(packId, revision.path));
    const bytes = await (await fetch(`data:image/png;base64,${png}`)).blob();
    await upload(id, bytes, signal);
  },
  async showcase(id, signal, packId, sceneId) {
    const pack = await readPack(packId);
    const scene = pack.scenes.find((item) => item.id === sceneId);
    if (!scene) throw new Error("The showcase scene no longer exists.");
    await upload(id, await assembleShowcaseScene(pack, scene), signal);
  },
  async film(id, signal, request) {
    const handle = offscreenFilm();
    if (!handle) throw new Error("The playground is not ready.");
    let told = 0;
    const { file, ...result } = await handle(request, signal, (done, total) => {
      if (performance.now() - told < 250 && done < total) return;
      told = performance.now();
      // Each also tells the engine that the page is still at work; losing one is nothing.
      void read(`progress/${id}`, { method: "POST", body: `${done} ${total}` }).catch(() => {});
    });
    if (file) await upload(id, file, signal);
    return result;
  },
};

/** Files go to the engine as they are; a big scene doesn't fit a DevTools message. */
const upload = (id: string, body: BodyInit, signal: AbortSignal) =>
  read(`uploads/${id}`, { method: "POST", body, signal });

const running = new Map<string, AbortController>();
/** Settles when the last command has ended: a cancelled one may still be drawing. */
let last: Promise<unknown> = Promise.resolve();
window.catkitHeadless = {
  probe: async () => {
    const gpu = await probeWebGpu().catch(() => null);
    return gpu ?? (await probeWebGl().catch(() => null));
  },
  run(id, command, given) {
    const { signal } = running.set(id, new AbortController()).get(id)!;
    const reply = last.then(async (): Promise<PageReply> => {
      try {
        signal.throwIfAborted();
        return { ok: true, result: await commands[command](id, signal, ...given) };
      } catch (cause) {
        return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
      } finally {
        running.delete(id);
      }
    });
    last = reply;
    return reply;
  },
  cancel: (id) => running.get(id)?.abort(),
};

const timeoutMs = Number(new URLSearchParams(location.search).get("timeout")) || undefined;
createRoot(document.getElementById("root")!).render(
  <AgentViewport {...(timeoutMs ? { timeoutMs } : {})} />,
);
