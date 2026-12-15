import fs from "node:fs";
import net from "node:net";
import path from "node:path";

type Service = "eve" | "playground";

// Ports are chosen per data directory, so every git worktree runs its own agent and
// playground bridge. Saving them lets a later launch find an agent it left running.
const portsFile = (dataDir: string) => path.join(dataDir, "ports.json");

function readPorts(dataDir: string): Partial<Record<Service, number>> {
  try {
    return JSON.parse(fs.readFileSync(portsFile(dataDir), "utf8"));
  } catch {
    return {};
  }
}

export function savedPort(dataDir: string, service: Service): number | undefined {
  const port = readPorts(dataDir)[service];
  return Number.isInteger(port) ? port : undefined;
}

export function savePort(dataDir: string, service: Service, port: number): void {
  fs.writeFileSync(portsFile(dataDir), JSON.stringify({ ...readPorts(dataDir), [service]: port }));
}

/** The preferred loopback port when it is free, otherwise any free one. */
export async function freePort(preferred = 0): Promise<number> {
  const probe = (port: number) =>
    new Promise<number>((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        const address = server.address();
        server.close(() => resolve(typeof address === "object" && address ? address.port : port));
      });
    });
  return probe(preferred).catch(() => probe(0));
}
