import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";

const gib = 1024 ** 3;

export interface Machine {
  platform: NodeJS.Platform;
  /** Bytes of main memory, and the threads it runs at once. */
  memory: number;
  threads: number;
  /** MiB on its smallest NVIDIA card, where there is one. */
  graphicsMemory?: number | undefined;
}

/**
 * How many Blenders build at once when the person sets no number. Two finish a batch in about
 * two thirds of the time and halve the wait for an agent behind it; each takes 1 GB of memory and
 * 2 GB of the graphics card's. Where that could crowd out the game or editor beside it, one.
 */
export function blendersFor({ platform, memory, threads, graphicsMemory }: Machine): number {
  // Reported memory is a little less than what is installed. A Mac's graphics share it.
  const enough = platform === "darwin" ? 23 : 15;
  const roomy = memory >= enough * gib && threads >= 8 && (graphicsMemory ?? Infinity) >= 7_500;
  return roomy ? 2 : 1;
}

/** Measures this computer for `blendersFor`. */
export async function thisMachine(): Promise<Machine> {
  const cards = await promisify(execFile)(
    "nvidia-smi",
    ["--query-gpu=memory.total", "--format=csv,noheader,nounits"],
    { timeout: 5_000, windowsHide: true },
  ).then(
    ({ stdout }) => stdout.split("\n").map(Number).filter(Boolean),
    () => [],
  );
  return {
    platform: process.platform,
    memory: os.totalmem(),
    threads: os.availableParallelism(),
    ...(cards.length && { graphicsMemory: Math.min(...cards) }),
  };
}
