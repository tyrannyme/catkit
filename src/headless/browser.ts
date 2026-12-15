import { spawn, type ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { lowerPriority } from "../main/low-priority.ts";
import { removeTemporary, temporaryFolder } from "../main/temporary.ts";
import { connectPipe } from "./cdp.ts";

/** What draws: the machine's GPU, or Chromium's own software renderer (SwiftShader). */
export type Graphics = "gpu" | "software";

/**
 * Headless Chromium picks SwiftShader on Linux unless ANGLE and the compositor are both
 * told to use Vulkan; then WebGPU gets the same GPU. Windows (D3D12) and macOS (Metal)
 * use the GPU without being told. Those flags must go when there is no GPU: with them and
 * no driver, Chromium offers neither WebGPU nor WebGL. SwiftShader needs every part told
 * too, or WebGPU computes but can't draw to a canvas.
 */
export function graphicsFlags(graphics: Graphics, platform = process.platform): string[] {
  if (graphics === "software")
    return [
      "--enable-unsafe-webgpu",
      "--use-angle=swiftshader",
      "--use-vulkan=swiftshader",
      "--enable-features=Vulkan",
    ];
  if (platform === "linux")
    return ["--enable-unsafe-webgpu", "--use-angle=vulkan", "--enable-features=Vulkan"];
  return ["--enable-unsafe-webgpu"];
}

function launchFlags(graphics: Graphics, profile: string, sandbox: boolean): string[] {
  return [
    // Full browsers need it; chrome-headless-shell ignores it.
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${profile}`,
    ...graphicsFlags(graphics),
    // Containers give /dev/shm 64 MB, which one large capture overflows.
    ...(process.platform === "linux" ? ["--disable-dev-shm-usage"] : []),
    ...(sandbox ? [] : ["--no-sandbox"]),
    // The page talks to the engine on this machine and to nothing else.
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-sync",
    "--disable-breakpad",
    "--metrics-recording-only",
    "--no-default-browser-check",
    "--no-first-run",
    "--no-service-autorun",
    "--mute-audio",
    "--password-store=basic",
    "--use-mock-keychain",
    "about:blank",
  ];
}

export type HeadlessBrowser = {
  /** Opens a page and returns its DevTools session. */
  open(url: string): Promise<string>;
  /** Evaluates an expression in a page and returns its value, waiting for promises. */
  evaluate<T>(session: string, expression: string): Promise<T>;
  closed: Promise<void>;
  close(): Promise<void>;
};

/**
 * Starts the browser in its own sandbox wherever the system has one. Containers mostly
 * don't, and Chromium then refuses to start; all it opens here is CatKit's own page.
 */
export async function launchBrowser(
  executable: string,
  graphics: Graphics,
  sandbox = process.platform !== "linux" || process.getuid?.() !== 0,
): Promise<HeadlessBrowser> {
  const profile = temporaryFolder("renderer");
  const child: ChildProcess = spawn(executable, launchFlags(graphics, profile, sandbox), {
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  lowerPriority(child);
  let log = "";
  child.stderr!.on("data", (data: Buffer) => (log = (log + data).slice(-4000)));
  const closed = new Promise<void>((resolve) => {
    const done = () => {
      removeTemporary(profile);
      resolve();
    };
    // "close" comes after the last words on stderr, when every process that had it is gone.
    child.once("close", done);
    child.once("exit", () => {
      cdp.close();
      setTimeout(done, 3_000).unref();
    });
    child.once("error", (cause) => {
      log += cause.message;
      cdp.close();
      done();
    });
  });
  const cdp = connectPipe(child.stdio[3] as Writable, child.stdio[4] as Readable, (method) => {
    // The browser outlives a page that ran out of memory, and that page never answers.
    if (method === "Inspector.targetCrashed") child.kill("SIGKILL");
  });
  try {
    await cdp.send("Browser.getVersion");
  } catch (cause) {
    child.kill("SIGKILL");
    await closed;
    // The second message is from Chrome's own sandbox program, as in Docker.
    if (sandbox && /no usable sandbox|failed to move to new namespace/i.test(log))
      return launchBrowser(executable, graphics, false);
    throw new Error(`Could not start ${executable}: ${log.trim() || "it closed at once."}`, {
      cause,
    });
  }
  return {
    closed,
    async open(url) {
      const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", {
        url: "about:blank",
      });
      const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      await cdp.send("Inspector.enable", {}, sessionId);
      const { errorText } = await cdp.send<{ errorText?: string }>(
        "Page.navigate",
        { url },
        sessionId,
      );
      if (errorText) throw new Error(`Could not open the renderer's page: ${errorText}`);
      return sessionId;
    },
    async evaluate<T>(session: string, expression: string) {
      const reply = await cdp.send<{
        result: { value: T };
        exceptionDetails?: { text: string; exception?: { description?: string } };
      }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session);
      if (reply.exceptionDetails)
        throw new Error(
          reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text,
        );
      return reply.result.value;
    },
    async close() {
      void cdp.send("Browser.close").catch(() => {});
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      await closed;
      clearTimeout(timer);
    },
  };
}
