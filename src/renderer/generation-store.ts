import type { GenerationJob } from "@shared/generation-jobs.ts";

/** The requests the dialogs make; the agent process validates them again. */
export type ImageRequest = {
  packId: string;
  modelId: string | null;
  name: string;
  prompt: string;
  imageModel: string;
  referenceIds: string[];
  aspectRatio?: string | null;
  threadId?: string | null;
};

export type ModelRequest = {
  packId: string;
  modelId: string | null;
  name?: string;
  source?: "text" | "image" | "multiview";
  prompt?: string;
  referenceId?: string;
  views?: Array<{ view: "front" | "left" | "back" | "right"; referenceId: string }>;
  model?: string;
  texture?: boolean;
  textureQuality?: "standard" | "detailed" | "extreme";
  faceLimit?: number;
  collectTaskId?: string;
  /** The first request's estimate, for a collected task whose cost Tripo doesn't report. */
  estimateCredits?: number | null;
  threadId?: string | null;
};

type Io = {
  request(method: "GET" | "POST", path: string, body?: unknown): Promise<{ job: GenerationJob }>;
  list(packId: string): Promise<{ jobs: GenerationJob[] }>;
  /** Calls `run` after `ms`; returns a way to cancel it. */
  later(run: () => void, ms: number): () => void;
};

export type TrackedJob = GenerationJob & {
  /** The user closed the card of a finished job. */
  dismissed: boolean;
  /** The agent stopped answering about a job that was running. */
  lost: boolean;
};

const pollMs = 1000;
const lostAfter = 4;

/**
 * Generations started from the window: the agent process runs them (the keys never reach
 * the window) and this polls each until it ends. A job outlives the dialog that started it,
 * and its card stays until dismissed.
 */
export function createGenerations(io: Io) {
  let jobs: TrackedJob[] = [];
  const listeners = new Set<() => void>();
  const finished = new Set<(job: GenerationJob) => void>();
  const timers = new Map<string, () => void>();
  const misses = new Map<string, number>();

  const publish = (next: TrackedJob[]) => {
    jobs = next;
    for (const listener of listeners) listener();
  };
  const update = (job: GenerationJob, patch: Partial<TrackedJob> = {}) => {
    const known = jobs.find((item) => item.id === job.id);
    const merged = { dismissed: false, lost: false, ...known, ...job, ...patch };
    publish(known ? jobs.map((item) => (item.id === job.id ? merged : item)) : [...jobs, merged]);
    return merged;
  };

  function track(job: GenerationJob, quiet = false): void {
    const was = jobs.find((item) => item.id === job.id);
    const tracked = update(job);
    if (job.state === "running") {
      timers.get(job.id)?.();
      timers.set(
        job.id,
        io.later(() => void poll(job.id), pollMs),
      );
    } else if (was?.state !== job.state) {
      timers.delete(job.id);
      if (!quiet) for (const listener of finished) listener(tracked);
    }
  }

  async function poll(id: string): Promise<void> {
    try {
      const { job } = await io.request("GET", `/${id}`);
      misses.delete(id);
      track(job);
    } catch (cause) {
      const known = jobs.find((item) => item.id === id);
      if (!known || known.state !== "running") return;
      const count = (misses.get(id) ?? 0) + 1;
      misses.set(id, count);
      if (count >= lostAfter) {
        timers.delete(id);
        const reason = cause instanceof Error ? cause.message : String(cause);
        const taskId = known.taskId;
        const ended = update(
          {
            ...known,
            state: "failed",
            endedAt: Date.now(),
            collectable: Boolean(taskId),
            error: `CatKit lost contact with the agent while this ran (${reason}). ${
              taskId
                ? `Tripo task ${taskId} may still finish and be charged. Use “Save finished task” on this card once it is done; that costs nothing more.`
                : "Check the pack before trying again: the result may have been saved."
            }`,
          },
          { lost: true },
        );
        for (const listener of finished) listener(ended);
        return;
      }
      timers.set(
        id,
        io.later(() => void poll(id), pollMs),
      );
    }
  }

  return {
    jobs: () => jobs,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Called once when a job ends, however it ended. */
    onFinished(listener: (job: GenerationJob) => void) {
      finished.add(listener);
      return () => void finished.delete(listener);
    },
    async startImage(request: ImageRequest): Promise<GenerationJob> {
      const { job } = await io.request("POST", "/image", request);
      track(job);
      return job;
    },
    async startModel(request: ModelRequest): Promise<GenerationJob> {
      const { job } = await io.request("POST", "/model", request);
      track(job);
      return job;
    },
    /** Stops waiting; the agent confirms on the next poll. */
    async cancel(id: string): Promise<void> {
      const { job } = await io.request("POST", `/${id}/cancel`);
      track(job);
      // The wait ends on the agent's next step; poll again soon rather than a second late.
      if (job.state === "running")
        timers.set(
          id,
          io.later(() => void poll(id), 150),
        );
    },
    /**
     * The pack's generations the agent still knows, after the window reloaded: running ones
     * are followed to their end, and stopped Tripo tasks stay collectable.
     */
    async restore(packId: string): Promise<void> {
      const { jobs: known } = await io.list(packId);
      for (const job of known) {
        if (jobs.some((item) => item.id === job.id)) continue;
        const open = job.state === "running" || (job.collectable && !job.collected);
        if (open) track(job, true);
      }
    },
    dismiss(id: string) {
      publish(jobs.map((item) => (item.id === id ? { ...item, dismissed: true } : item)));
    },
  };
}

export type Generations = ReturnType<typeof createGenerations>;
