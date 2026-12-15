import { pathToFileURL } from "node:url";
import { net, protocol } from "electron";
import { packFile } from "./store.ts";

const scheme = "catkit-asset";

// Before the app is ready, as Electron requires: the window loads pack images by URL.
protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

/**
 * Serves pack images at `catkit-asset://<pack id>/<path>`. The browser loads and decodes
 * them off the threads the window needs; read over IPC, a pack's captures held this
 * process, which also carries window input, for most of a second.
 */
export function serveAssets(): void {
  protocol.handle(scheme, async (request) => {
    try {
      const url = new URL(request.url);
      const relative = decodeURIComponent(url.pathname.slice(1));
      if (!/\.(?:png|jpe?g|webp)$/i.test(relative)) throw new Error("Not an image.");
      return await net.fetch(pathToFileURL(packFile(url.hostname, relative)).toString());
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
