import net from "node:net";

export type BlenderCommand = { type: string; params: Record<string, string> };

/**
 * A stand-in for Blender's socket: reads one JSON command per connection and
 * writes what `handle` returns, as JSON unless it is a Buffer. Returning
 * undefined sends nothing, for handlers that answer through the socket
 * themselves, and a thrown error becomes Blender's error reply. Commands run
 * one at a time, as on Blender's main thread, and CATKIT_BLENDER_PORT points CatKit at
 * it until it closes.
 */
export async function fakeBlender(
  handle: (command: BlenderCommand, socket: net.Socket) => unknown,
): Promise<{ port: number; close(): Promise<void> }> {
  let tail = Promise.resolve();
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let pending = "";
    socket.on("data", (chunk) => {
      pending += chunk.toString("utf8");
      let command: BlenderCommand;
      try {
        command = JSON.parse(pending) as BlenderCommand;
      } catch {
        return;
      }
      pending = "";
      tail = tail.then(async () => {
        let reply: unknown;
        try {
          reply = await handle(command, socket);
        } catch (error) {
          reply = {
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          };
        }
        if (reply === undefined || socket.destroyed) return;
        socket.write(Buffer.isBuffer(reply) ? reply : JSON.stringify(reply));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  const previous = process.env.CATKIT_BLENDER_PORT;
  process.env.CATKIT_BLENDER_PORT = String(port);
  return {
    port,
    close: async () => {
      if (previous === undefined) delete process.env.CATKIT_BLENDER_PORT;
      else process.env.CATKIT_BLENDER_PORT = previous;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export const success = (result: unknown) => ({ status: "success", result });
