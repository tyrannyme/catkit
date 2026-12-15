function isBrokenPipe(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EPIPE";
}

/** A GUI app must keep running when the shell that launched it closes. */
export function guardClosedOutputPipes(): void {
  const streams = [process.stdout, process.stderr];
  const closed = [false, false];

  streams.forEach((stream, index) => {
    stream?.on("error", (error: Error) => {
      if (!isBrokenPipe(error)) throw error;
      closed[index] = true;
    });
  });

  for (const [method, streamIndex] of [
    ["log", 0],
    ["info", 0],
    ["debug", 0],
    ["warn", 1],
    ["error", 1],
  ] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      if (closed[streamIndex]) return;
      try {
        original(...args);
      } catch (error) {
        if (!isBrokenPipe(error)) throw error;
        closed[streamIndex] = true;
      }
    };
  }
}
