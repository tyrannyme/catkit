import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CatkitError, errorInfo, type ErrorInfo } from "../shared/errors.ts";
import { damagedFile, readJson, writeJson } from "../main/json-file.ts";
import type { JobState, Result } from "./protocol.ts";

export interface SavedRevision {
  modelId: string;
  revisionId: string;
}

export interface JobRecord {
  id: string;
  operation: string;
  /** What it works on, for lists: "Barrel", "12 models". */
  label: string;
  owner: string;
  packId?: string;
  modelIds?: string[];
  /** The caller's own name for the request: the same one gets this job again, not a second one. */
  requestId?: string;
  inputHash: string;
  state: JobState;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  /** Paid tasks it started at a provider, which may finish there after the job has ended. */
  providerTasks?: string[];
  /** Revisions it saved. They stand even when the job then failed or its engine died. */
  saved?: SavedRevision[];
  result?: Result;
  error?: ErrorInfo;
  /** Its file couldn't be written when it ended, so only this engine knows. Kept in memory only. */
  unsaved?: true;
  /** How far it is while it runs, such as "2 of 7: Daymark". Kept in memory only. */
  progress?: string;
}

export interface JobRequest {
  operation: string;
  label: string;
  owner: string;
  packId?: string | undefined;
  modelIds?: string[] | undefined;
  requestId?: string | undefined;
  input: unknown;
}

export interface RunningJob {
  id: string;
  signal: AbortSignal;
  /** Where its images and other output files go. */
  folder: string;
  /** Its first turn came: it is no longer only waiting in line. */
  started(): void;
  providerTask(id: string): void;
  progress(text: string): void;
}

const day = 24 * 60 * 60 * 1000;
const finished = (record: JobRecord) => record.state !== "queued" && record.state !== "running";

/** The same for the same fields in any order, as clients don't keep it. */
export const inputHash = (value: unknown): string => {
  const text = JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
};

/** Made from who asked and their name for the request, so a record that can't be read still says whose it was. */
const idFor = (owner: string, requestId: string = randomUUID()) =>
  `job-${createHash("sha256")
    .update(JSON.stringify([owner, requestId]))
    .digest("hex")
    .slice(0, 12)}`;

const uncertain =
  "See first what is in the pack: it may be done. If it isn't, ask again, with a new requestId if you gave one.";

/** A failure must not read as "nothing happened, try again" once something did, or may have. */
function afterwards(saved: SavedRevision[] | undefined, tasks: string[] = []): { next?: string } {
  if (saved?.length)
    return { next: "It saved a revision first (saved). Inspect that; don't repeat the call." };
  if (tasks.length)
    return {
      next: `The paid task ${tasks.at(-1)} may still finish. Collect it at no cost with generate_3d_model { collectTaskId } instead of paying again.`,
    };
  if (!saved) return { next: uncertain };
  return {};
}

/**
 * Work that outlives the call that asked for it. Each job has its record on disk before
 * it runs, so its outcome can be read later, and an engine that starts after a crash
 * knows what was cut short.
 */
export function createJobs(options: {
  library: string;
  /**
   * The revisions in the library that a job saved, whatever its record says. Undefined when
   * it may have saved something that can't be told from here.
   */
  savedBy(record: JobRecord): SavedRevision[] | undefined;
  onChange?(record: JobRecord): void;
}) {
  const folder = path.join(options.library, "jobs");
  const fileOf = (id: string) => path.join(folder, `${id}.json`);
  /** Every record of the last day, without results: those stay on disk. */
  const records = new Map<string, JobRecord>();
  /** Whole records of ended jobs that their files lack, as on a full disk. */
  const unsaved = new Map<string, JobRecord>();
  let stopping = false;
  const running = new Map<string, { controller: AbortController; done: Promise<void> }>();

  const keep = (record: JobRecord) => {
    const { result: _result, ...kept } = record;
    records.set(record.id, kept);
    options.onChange?.(kept);
  };
  /** The work goes on without its record, and whoever waits for it gets the result all the same. */
  const save = (record: JobRecord) => {
    try {
      writeJson(fileOf(record.id), record);
    } catch (error) {
      console.error(`[catkit] Could not save the record of ${record.id}:`, error);
      if (finished(record)) unsaved.set(record.id, record);
    }
    keep(record);
  };
  const saveAgain = () => {
    for (const [id, record] of unsaved)
      try {
        writeJson(fileOf(id), record);
        unsaved.delete(id);
      } catch {
        // Said when it ended.
      }
  };

  const removeOld = () => {
    for (const record of records.values())
      if (finished(record) && Date.now() - Date.parse(record.finishedAt!) > day) {
        records.delete(record.id);
        unsaved.delete(record.id);
        fs.rmSync(fileOf(record.id), { force: true });
        fs.rmSync(path.join(folder, record.id), { recursive: true, force: true });
      }
  };

  /** A record that can't be read still stands for its job, whose outcome nobody knows then. */
  const load = (id: string): JobRecord | undefined => {
    const file = fileOf(id);
    try {
      const record = readJson<Partial<JobRecord> | null>(file, uncertain);
      if (record === undefined) return undefined;
      if (record?.id === id && record.state && record.createdAt) return record as JobRecord;
      throw damagedFile(file, "it isn't a whole record", uncertain);
    } catch (error) {
      if (!(error instanceof CatkitError)) throw error;
      const at = fs.statSync(file).mtime.toISOString();
      return {
        operation: "unknown",
        label: "",
        owner: "",
        inputHash: "",
        createdAt: at,
        ...records.get(id),
        id,
        state: "interrupted",
        finishedAt: at,
        error: {
          ...errorInfo(error),
          message: `What became of this job is unknown. ${error.message}`,
        },
      };
    }
  };

  fs.mkdirSync(folder, { recursive: true });
  for (const name of fs.readdirSync(folder)) {
    const record = name.endsWith(".json") && load(path.parse(name).name);
    if (!record) continue;
    if (finished(record)) {
      const { result: _result, ...kept } = record;
      records.set(record.id, kept);
      continue;
    }
    const saved = options.savedBy(record);
    save({
      ...record,
      state: "interrupted",
      finishedAt: new Date().toISOString(),
      ...(saved?.length && { saved }),
      error: {
        code: "interrupted",
        message: "CatKit's engine stopped while this job ran.",
        next: "Make the same call again: nothing was saved.",
        ...afterwards(saved, record.providerTasks),
      },
    });
  }
  removeOld();
  const cleaning = setInterval(
    () => {
      removeOld();
      saveAgain();
    },
    60 * 60 * 1000,
  );
  cleaning.unref();

  const find = (id: string): JobRecord => {
    const exact = records.get(id);
    const matches = exact
      ? [exact]
      : [...records.values()].filter((item) => item.id.startsWith(id));
    if (matches.length === 1 && id) return matches[0]!;
    throw new CatkitError(
      matches.length ? "ambiguous" : "not_found",
      matches.length ? `Several jobs start with ${id}.` : `No job ${id}. Jobs are kept for a day.`,
      "list_jobs has their IDs.",
    );
  };

  return {
    start(request: JobRequest, run: (job: RunningJob) => Promise<Result>): JobRecord {
      const id = idFor(request.owner, request.requestId);
      const controller = new AbortController();
      let record: JobRecord = {
        id,
        operation: request.operation,
        label: request.label,
        owner: request.owner,
        ...(request.packId && { packId: request.packId }),
        ...(request.modelIds?.length && { modelIds: request.modelIds }),
        ...(request.requestId && { requestId: request.requestId }),
        inputHash: inputHash(request.input),
        state: "queued",
        createdAt: new Date().toISOString(),
      };
      // Work that can't be put on record at all doesn't start.
      writeJson(fileOf(id), record);
      // A request tried again replaces its earlier outcome, which may never have been saved.
      unsaved.delete(id);
      keep(record);
      const started = () => {
        if (record.state !== "queued") return;
        record = { ...record, state: "running", startedAt: new Date().toISOString() };
        save(record);
      };
      const finish = (end: Pick<JobRecord, "state" | "result" | "error">) => {
        const saved = options.savedBy(record);
        const { error } = end;
        record = {
          ...record,
          ...end,
          finishedAt: new Date().toISOString(),
          ...(saved?.length && { saved }),
          ...(error && { error: { ...error, ...afterwards(saved ?? [], record.providerTasks) } }),
        };
        running.delete(id);
        save(record);
      };
      const job: RunningJob = {
        id,
        signal: controller.signal,
        folder: path.join(folder, id),
        started,
        progress(text) {
          const kept = records.get(id);
          if (kept && !finished(kept)) records.set(id, { ...kept, progress: text });
        },
        providerTask(task) {
          record = { ...record, providerTasks: [...(record.providerTasks ?? []), task] };
          save(record);
        },
      };
      const done = Promise.resolve()
        .then(() => run(job))
        .then(
          (result) => finish({ state: "done", result }),
          (cause: unknown) =>
            controller.signal.aborted
              ? finish({
                  state: stopping ? "interrupted" : "cancelled",
                  // Keep context added around the cancellation, never an unrelated failure.
                  error: errorInfo(
                    cause instanceof Error && cause.cause === controller.signal.reason
                      ? cause
                      : controller.signal.reason,
                  ),
                })
              : finish({ state: "failed", error: errorInfo(cause) }),
        );
      running.set(id, { controller, done });
      return record;
    },
    /** The record once the job has ended, or as it stands when the wait runs out. */
    async wait(id: string, milliseconds: number): Promise<JobRecord> {
      const { id: found } = find(id);
      const job = running.get(found);
      if (job && milliseconds > 0) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          job.done,
          new Promise<void>((resolve) => (timer = setTimeout(resolve, milliseconds))),
        ]);
        clearTimeout(timer);
      }
      return this.read(found);
    },
    /** The whole record, result included. */
    read(id: string): JobRecord {
      const record = find(id);
      const lost = unsaved.get(record.id);
      if (lost) return { ...lost, unsaved: true };
      return (finished(record) && load(record.id)) || record;
    },
    async cancel(id: string): Promise<JobRecord> {
      const record = find(id);
      const job = running.get(record.id);
      job?.controller.abort(
        new CatkitError("cancelled", "A client cancelled the job with cancel_job."),
      );
      // Work that can't be interrupted, such as a provider's reply, ends by itself.
      return this.wait(record.id, 10_000);
    },
    /** Newest first. */
    list: (): JobRecord[] =>
      [...records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    activeIn(packId: string, except?: string | null): JobRecord | undefined {
      for (const id of running.keys()) {
        const job = records.get(id);
        if (id !== except && job?.packId === packId) return job;
      }
      return undefined;
    },
    /** What an owner's request by this name became, whatever it asked for. */
    byRequest: (owner: string, requestId: string): JobRecord | undefined =>
      records.get(idFor(owner, requestId)),
    /** Everyone's requests by this name and with this input. */
    sameRequest: (requestId: string, hash: string): JobRecord[] =>
      [...records.values()].filter(
        (record) => record.requestId === requestId && record.inputHash === hash,
      ),
    /** Whether it ended without leaving anything, so that asking again may run it again. */
    cameToNothing(record: JobRecord): boolean {
      if (record.saved?.length || record.providerTasks?.length) return false;
      if (record.state === "failed") return true;
      return record.state === "interrupted" && options.savedBy(record)?.length === 0;
    },
    get active(): number {
      return running.size;
    },
    async close(): Promise<void> {
      clearInterval(cleaning);
      stopping = true;
      const all = [...running.values()];
      for (const { controller } of all)
        controller.abort(new CatkitError("interrupted", "CatKit's engine is stopping."));
      await Promise.all(all.map(({ done }) => done));
      saveAgain();
    },
  };
}

export type Jobs = ReturnType<typeof createJobs>;
