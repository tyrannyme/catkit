import { prepareHdriMaps } from "./hdri-prepare.ts";

/** Decodes an HDRI file and sends the prepared pixels back without copying them. */
self.onmessage = (event: MessageEvent<Uint8Array>) => {
  try {
    const maps = prepareHdriMaps(event.data);
    self.postMessage(
      { maps },
      { transfer: [maps.half.buffer, maps.trace.data.buffer] as ArrayBuffer[] },
    );
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : String(cause) });
  }
};
