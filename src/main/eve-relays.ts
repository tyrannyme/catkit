import net from "node:net";

/**
 * Local ports that forward every byte to Eve. Chromium opens at most six HTTP/1.1
 * connections to one host and port, and each running conversation keeps an event stream
 * open, so with six running the window's other calls to Eve (a new message, the
 * readiness check) wait forever. Conversations spread over these ports instead, each
 * with its own six.
 */
export async function startRelays(
  host: string,
  targetPort: () => number,
  count: number,
): Promise<{ ports: number[]; close(): void }> {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<net.Server>((resolve, reject) => {
          const server = net.createServer((socket) => {
            const upstream = net.connect(targetPort(), host);
            const close = () => {
              socket.destroy();
              upstream.destroy();
            };
            for (const end of [socket, upstream]) {
              end.on("error", close);
              end.on("close", close);
            }
            socket.pipe(upstream).pipe(socket);
          });
          server.once("error", reject);
          server.listen(0, host, () => resolve(server));
        }),
    ),
  );
  for (const server of servers) server.unref();
  return {
    ports: servers.map((server) => (server.address() as net.AddressInfo).port),
    close: () => servers.forEach((server) => server.close()),
  };
}
