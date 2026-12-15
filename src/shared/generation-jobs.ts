/** A generation the user started from the window, as the agent process reports it. */
export type JobResult =
  | {
      kind: "image";
      referenceId: string;
      path: string;
      name: string;
      modelId: string | null;
      model: string;
      costUsd: number | null;
    }
  | {
      kind: "model";
      modelId: string;
      revisionId: string;
      name: string;
      taskId: string;
      credits: number;
      creditsEstimated: boolean;
      costUsd: number;
      checks: "pass" | "fail" | "unavailable";
      checkErrors: string[];
      revisionCount: number;
      alreadySaved: boolean;
      note?: string | undefined;
      /** Why the checks didn't run, when they didn't. */
      checkReason?: string | undefined;
    };

export type GenerationJob = {
  id: string;
  kind: "image" | "model";
  packId: string;
  label: string;
  state: "running" | "done" | "failed" | "cancelled";
  stage: string;
  /** Tripo's percentage while the task runs. */
  progress: number | null;
  startedAt: number;
  endedAt: number | null;
  /** Tripo's task, once started: it may finish and be charged even if waiting stopped. */
  taskId: string | null;
  result: JobResult | null;
  error: string | null;
  /** What a stopped Tripo task needs to be collected under the same model, even after a reload. */
  target: {
    modelId: string | null;
    name: string | null;
    threadId: string | null;
    estimateCredits: number | null;
  } | null;
  /** Waiting stopped (cancelled, timed out) or saving failed after Tripo finished: the task can be collected without paying again. */
  collectable: boolean;
  /** Collected since, by another job. */
  collected: boolean;
  /** Spend could not be recorded in the conversation's usage; the generation itself is saved. */
  spendError: string | null;
};

/** The seconds a job has run, or ran. */
export const jobSeconds = (job: Pick<GenerationJob, "startedAt" | "endedAt">, now = Date.now()) =>
  Math.max(0, Math.round(((job.endedAt ?? now) - job.startedAt) / 1000));

/** 0:07, 2:41 */
export const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
