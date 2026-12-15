import * as THREE from "three/webgpu";
import type { EncodeReply, EncodeRequest } from "./image-encoder-worker.ts";

export type RendererBackend = "WebGPU" | "WebGL2";

/** `localStorage["catkit:renderer"] = "webgl2"` forces the WebGL 2 fallback, for testing it. */
function forceWebGL(): boolean {
  try {
    return globalThis.localStorage?.getItem("catkit:renderer") === "webgl2";
  } catch {
    return false;
  }
}

/**
 * The renderer every CatKit view draws with: WebGPU where the GPU offers it,
 * otherwise three's WebGL 2 backend for the same node materials. Neutral tone
 * mapping keeps palette colours their hue and saturation up to the highlights,
 * where ACES pushed saturated colours towards other hues. Call `await renderer.init()`
 * before drawing.
 */
export function createRenderer(
  options: { alpha?: boolean; antialias?: boolean } = {},
): THREE.WebGPURenderer {
  const renderer = new THREE.WebGPURenderer({
    // The viewport anti-aliases in its own frame passes; offscreen sheets multisample.
    antialias: options.antialias ?? false,
    alpha: options.alpha ?? false,
    // One GPU for every view: a second adapter (an integrated GPU) can't share canvases.
    powerPreference: "high-performance",
    forceWebGL: forceWebGL(),
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  // Lights pick their filter (viewport-shadows.ts); PCF is the default for the rest.
  renderer.shadowMap.type = THREE.PCFShadowMap;
  releaseStorageOnDispose(renderer);
  return renderer;
}

type StorageRenderer = {
  backend: Record<
    "createStorageAttribute" | "createIndirectStorageAttribute",
    (attribute: THREE.BufferAttribute) => void
  >;
  /** Three's attribute store: `delete` destroys an attribute's GPU buffer. */
  _attributes: { delete(attribute: THREE.BufferAttribute): unknown } | null;
};

/**
 * Three frees a geometry's buffers with the geometry, but a storage buffer that only
 * compute reads keeps its GPU memory after `attribute.dispose()`, until the attribute
 * is garbage collected, and the renderer may never collect it. The path tracer
 * reallocates its ray pool, hundreds of MB, whenever its path budget changes: twice
 * per capture. Destroy each storage buffer when its attribute is disposed.
 */
export function releaseStorageOnDispose(renderer: THREE.WebGPURenderer): void {
  const target = renderer as unknown as StorageRenderer;
  for (const name of ["createStorageAttribute", "createIndirectStorageAttribute"] as const) {
    // The WebGL 2 fallback has no indirect storage buffers; it never creates one.
    if (typeof target.backend[name] !== "function") continue;
    const create = target.backend[name].bind(target.backend);
    target.backend[name] = (attribute) => {
      create(attribute);
      const release = () => {
        attribute.removeEventListener("dispose", release);
        target._attributes?.delete(attribute);
      };
      attribute.addEventListener("dispose", release);
    };
  }
}

export function rendererBackend(renderer: THREE.WebGPURenderer): RendererBackend {
  return (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? "WebGPU" : "WebGL2";
}

/** Names of the renderers that draw on the processor: Chromium's own and Mesa's. */
export const isSoftwareRenderer = (name: string) =>
  /swiftshader|llvmpipe|lavapipe|basic render/i.test(name);

/** Whether an initialized renderer draws without a GPU, a thousand times slower than with one. */
export function drawsInSoftware(renderer: THREE.WebGPURenderer): boolean {
  const { device, gl } = renderer.backend as {
    device?: { adapterInfo?: GPUAdapterInfo };
    gl?: WebGL2RenderingContext;
  };
  if (device) {
    const info = device.adapterInfo;
    if (!info) return false;
    return (
      info.isFallbackAdapter === true ||
      isSoftwareRenderer(`${info.architecture} ${info.description}`)
    );
  }
  const names = gl?.getExtension?.("WEBGL_debug_renderer_info");
  return !!names && isSoftwareRenderer(String(gl!.getParameter(names.UNMASKED_RENDERER_WEBGL)));
}

/**
 * Three refreshes ambient occlusion, shadows, bloom and SMAA once per frame, and counts
 * frames by the display's. Call this before each frame drawn between those, as a capture's
 * are, or it shows the occlusion and shadows of the last view, at the last size.
 */
export function beginFrame(renderer: THREE.WebGPURenderer): void {
  (
    renderer as unknown as { _nodes?: { nodeFrame: { update(): void } } }
  )._nodes?.nodeFrame.update();
}

/** Resolves once the GPU has finished the work submitted so far. */
export async function gpuIdle(renderer: THREE.WebGPURenderer): Promise<void> {
  const backend = renderer.backend as {
    device?: GPUDevice;
    gl?: WebGL2RenderingContext;
  };
  if (backend.device) await backend.device.queue.onSubmittedWorkDone();
  else if (backend.gl) {
    const gl = backend.gl;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!sync) return;
    try {
      while (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED)
        await new Promise((resolve) => setTimeout(resolve, 1));
    } finally {
      gl.deleteSync(sync);
    }
  }
}

type DeviceLossInfo = { api: string; message: string; reason?: string | null };
type LossAware = { onDeviceLost(info: DeviceLossInfo): void; _isDeviceLost?: boolean };

/** Whether the renderer's GPU device was lost, as after a driver reset. */
export function deviceLost(renderer: THREE.WebGPURenderer): boolean {
  return (renderer as unknown as LossAware)._isDeviceLost === true;
}

/** Call `onLost` once the renderer's GPU device is gone, after three's own handling. */
export function watchDeviceLoss(
  renderer: THREE.WebGPURenderer,
  onLost: (info: DeviceLossInfo) => void,
): void {
  const target = renderer as unknown as LossAware;
  const handle = target.onDeviceLost.bind(renderer);
  target.onDeviceLost = (info) => {
    handle(info);
    // Three only logs and sets the flag; set it here too in case that changes.
    target._isDeviceLost = true;
    onLost(info);
  };
}

/** A lost device draws nothing; a picture taken from it must not pass for a render. */
export function assertDevice(renderer: THREE.WebGPURenderer): void {
  if (deviceLost(renderer)) throw new Error("The GPU was reset while drawing. Try again.");
}

/**
 * Initialise a renderer, then start what draws with it. `ready` settles either way:
 * it rejects when the renderer can't start, when `start` throws, or when `dispose`
 * comes first, so nothing waits on a view that will never exist. Disposing before
 * the renderer is ready releases its device as soon as it has one.
 */
export function startRenderer(
  renderer: Pick<THREE.WebGPURenderer, "init" | "dispose">,
  start: () => () => void,
  onError: (message: string) => void,
) {
  let disposed = false;
  let stop: (() => void) | undefined;
  const ready = renderer.init().then(
    () => {
      if (disposed) {
        void renderer.dispose();
        throw new Error("The viewport was closed before it started.");
      }
      try {
        stop = start();
      } catch (cause) {
        const message = `The 3D view could not start: ${cause instanceof Error ? cause.message : String(cause)}`;
        onError(message);
        throw new Error(message, { cause });
      }
    },
    (cause: unknown) => {
      const message = `The 3D view could not start: ${cause instanceof Error ? cause.message : String(cause)}`;
      if (!disposed) onError(message);
      throw new Error(message, { cause });
    },
  );
  // Callers await `ready` when they need the view; nobody else should see the rejection.
  ready.catch(() => {});
  return {
    ready,
    dispose() {
      disposed = true;
      stop?.();
      stop = undefined;
    },
    started: () => stop !== undefined,
  };
}

let offscreen: Promise<THREE.WebGPURenderer> | undefined;

/**
 * One multisampled renderer for thumbnails and turnaround sheets: a GPU device and
 * its compiled pipelines cost far more than any single render. A lost device drops
 * it, so the next caller starts a new one.
 */
export function offscreenRenderer(): Promise<THREE.WebGPURenderer> {
  if (offscreen) return offscreen;
  const renderer = createRenderer({ alpha: true, antialias: true });
  const pending = renderer.init().then(() => renderer);
  offscreen = pending;
  const drop = () => {
    if (offscreen === pending) offscreen = undefined;
  };
  watchDeviceLoss(renderer, drop);
  pending.catch(drop);
  return pending;
}

/**
 * The frame just drawn, as a PNG data URL; call it within the task that drew it, as long
 * as a WebGPU canvas holds its frame. Read from the canvas itself: full Chrome run
 * headless composites in software, where a 2D canvas draws a WebGPU canvas as nothing.
 */
export function canvasSnapshot(renderer: THREE.WebGPURenderer): string {
  return renderer.domElement.toDataURL("image/png");
}

/** The frame just drawn, to draw on a 2D canvas; taken now, and safe where a direct copy isn't. */
export function canvasFrame(renderer: THREE.WebGPURenderer): Promise<ImageBitmap> {
  return new Promise<Blob>((resolve, reject) =>
    renderer.domElement.toBlob((blob) =>
      blob ? resolve(blob) : reject(new Error("Could not copy the rendered image.")),
    ),
  ).then(createImageBitmap);
}

/**
 * Draws each frame just rendered on a 2D canvas, for a film's many: read back from the GPU into
 * one buffer, in about 10 ms, where `canvasFrame`'s PNG takes up to a second each.
 */
export function frameReader(renderer: THREE.WebGPURenderer) {
  const { device, context } = renderer.backend as { device?: GPUDevice; context?: unknown };
  let buffer: GPUBuffer | undefined;
  return {
    async draw(onto: CanvasRenderingContext2D, width: number, height: number): Promise<void> {
      // WebGL's canvas draws as it is, within the task that rendered it.
      if (!device) return void onto.drawImage(renderer.domElement, 0, 0, width, height);
      const texture = (context as GPUCanvasContext).getCurrentTexture();
      // Rows of a copy start at multiples of 256 bytes.
      const bytesPerRow = Math.ceil((texture.width * 4) / 256) * 256;
      const size = bytesPerRow * texture.height;
      if (buffer?.size !== size) {
        buffer?.destroy();
        buffer = device.createBuffer({
          size,
          // MAP_READ and COPY_DST, whose names TypeScript's DOM types leave out.
          usage: 0x1 | 0x8,
        });
      }
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [
        texture.width,
        texture.height,
      ]);
      const format = texture.format.startsWith("bgra") ? "BGRX" : "RGBX";
      const visibleRect = { x: 0, y: 0, width: texture.width, height: texture.height };
      device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(0x1);
      const frame = new VideoFrame(buffer.getMappedRange(), {
        format,
        codedWidth: bytesPerRow / 4,
        codedHeight: visibleRect.height,
        visibleRect,
        timestamp: 0,
      });
      buffer.unmap();
      onto.drawImage(frame, 0, 0, width, height);
      frame.close();
    },
    dispose: () => buffer?.destroy(),
  };
}

let encoder: Worker | undefined;
let lastEncode = 0;
const encodes = new Map<number, { resolve(blob: Blob): void; reject(cause: Error): void }>();

function imageEncoder(): Worker {
  if (encoder) return encoder;
  const worker = new Worker(new URL("./image-encoder-worker.ts", import.meta.url), {
    type: "module",
  });
  worker.onmessage = ({ data }: MessageEvent<EncodeReply>) => {
    const encode = encodes.get(data.id);
    encodes.delete(data.id);
    if ("error" in data) encode?.reject(new Error(data.error));
    else encode?.resolve(data.blob);
  };
  worker.onerror = (event) => {
    encoder = undefined;
    for (const encode of encodes.values()) encode.reject(new Error(event.message));
    encodes.clear();
  };
  return (encoder = worker);
}

/**
 * The frame just drawn, copied now and encoded in a worker. A 2D canvas's `toBlob` reads
 * the pixels back from the GPU on this thread, about 40 ms for one thumbnail.
 */
export function canvasBlob(
  renderer: THREE.WebGPURenderer,
  type = "image/webp",
  quality = 0.9,
): Promise<Blob> {
  // Taken within this task, which is as long as a WebGPU canvas holds its frame.
  const frame = createImageBitmap(renderer.domElement);
  return frame.then(
    (bitmap) =>
      new Promise((resolve, reject) => {
        const id = ++lastEncode;
        encodes.set(id, { resolve, reject });
        const request: EncodeRequest = { id, bitmap, type, quality };
        imageEncoder().postMessage(request, [bitmap]);
      }),
  );
}
