/** Who waits for a turn, and for what. */
export interface Turn {
  owner: string;
  /** What it is for, told to those behind it: "Golem build". */
  label?: string | undefined;
  /** Finds the job's place in line. */
  jobId?: string | null;
  signal?: AbortSignal | undefined;
  onStart?: (() => void) | undefined;
}

interface Waiting extends Turn {
  start(): void;
}

interface Line {
  capacity: number;
  running: Set<Turn>;
  /** Waiting turns by owner. The first owner in the map is served next, then moves to the back. */
  owners: Map<string, Waiting[]>;
}

export interface TurnPlace {
  ahead: number;
  running: boolean;
  label?: string;
}

/** How many turns are served before the first waiting one that `wanted` picks; null without one. */
function turnsBefore(line: Line, wanted: (turn: Turn) => boolean): number | null {
  const owners = [...line.owners.values()];
  for (const [ownerIndex, queue] of owners.entries()) {
    const place = queue.findIndex(wanted);
    if (place < 0) continue;
    const others = owners.reduce(
      (sum, other, index) =>
        index === ownerIndex
          ? sum
          : sum + Math.min(other.length, place + (index < ownerIndex ? 1 : 0)),
      0,
    );
    return line.running.size + place + others;
  }
  return null;
}

/**
 * Shares out what there is little of: Blender workers, the renderer, and each model,
 * which one job writes at a time. Every resource has its own line, served round robin
 * across owners, so one agent's fifty builds don't hold up another's single one.
 */
export function createScheduler(capacities: Record<string, number>) {
  const lines = new Map<string, Line>();

  const lineFor = (resource: string): Line => {
    let line = lines.get(resource);
    if (!line) {
      line = { capacity: capacities[resource] ?? 1, running: new Set(), owners: new Map() };
      lines.set(resource, line);
    }
    return line;
  };

  const serve = (resource: string, line: Line) => {
    while (line.running.size < line.capacity) {
      const next = line.owners.entries().next().value;
      if (!next) break;
      const [owner, queue] = next;
      const turn = queue.shift()!;
      line.owners.delete(owner);
      if (queue.length) line.owners.set(owner, queue);
      line.running.add(turn);
      turn.start();
    }
    // A line exists for every model ever written otherwise.
    if (!line.running.size && !line.owners.size) lines.delete(resource);
  };

  const enter = (resource: string, turn: Turn): Promise<() => void> =>
    new Promise((resolve, reject) => {
      turn.signal?.throwIfAborted();
      const line = lineFor(resource);
      const leaveQueue = () => {
        const queue = line.owners.get(turn.owner)?.filter((item) => item !== waiting);
        if (queue?.length) line.owners.set(turn.owner, queue);
        else line.owners.delete(turn.owner);
        serve(resource, line);
        reject(turn.signal!.reason);
      };
      const waiting: Waiting = {
        ...turn,
        start() {
          turn.signal?.removeEventListener("abort", leaveQueue);
          turn.onStart?.();
          resolve(() => {
            line.running.delete(waiting);
            serve(resource, line);
          });
        },
      };
      turn.signal?.addEventListener("abort", leaveQueue, { once: true });
      const queue = line.owners.get(turn.owner);
      if (queue) queue.push(waiting);
      else line.owners.set(turn.owner, [waiting]);
      serve(resource, line);
    });

  return {
    capacity: (resource: string) => capacities[resource] ?? 1,
    /** Serves more turns of a resource at once, those already waiting included. */
    widen(resource: string, capacity: number) {
      capacities[resource] = capacity;
      const line = lines.get(resource);
      if (!line) return;
      line.capacity = capacity;
      serve(resource, line);
    },
    async use<T>(resource: string, turn: Turn, run: () => Promise<T>): Promise<T> {
      const leave = await enter(resource, turn);
      try {
        return await run();
      } finally {
        leave();
      }
    },
    /** Takes several resources, always in the same order, so two jobs never wait on each other. */
    async useAll<T>(resources: string[], turn: Turn, run: () => Promise<T>): Promise<T> {
      const [first, ...rest] = [...new Set(resources)].sort();
      if (first === undefined) return run();
      return this.use(first, turn, () => this.useAll(rest, turn, run));
    },
    /**
     * How many turns come before the job's, or null when it waits for nothing. A job that
     * has several turns waits for nobody while one of them runs.
     */
    ahead(jobId: string): number | null {
      for (const line of lines.values()) {
        if ([...line.running].some((turn) => turn.jobId === jobId)) return null;
        const ahead = turnsBefore(line, (turn) => turn.jobId === jobId);
        if (ahead !== null) return ahead;
      }
      return null;
    },
    /** Where the owner's first turn at a resource stands, and whose turn it is now. */
    place(resource: string, owner: string): TurnPlace | null {
      const line = lines.get(resource);
      if (!line) return null;
      const now = [...line.running];
      const own = now.find((turn) => turn.owner === owner);
      const ahead = own ? 0 : turnsBefore(line, (turn) => turn.owner === owner);
      if (ahead === null) return null;
      const label = (own ?? now[0])?.label;
      return { ahead, running: !!own, ...(label && { label }) };
    },
  };
}

export type Scheduler = ReturnType<typeof createScheduler>;
