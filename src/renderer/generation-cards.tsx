import { useEffect, useState, type ReactNode } from "react";
import { Box, Check, CircleAlert, Image as ImageIcon, LoaderCircle, X } from "@/icons.tsx";
import { clock, jobSeconds } from "@shared/generation-jobs.ts";
import { creditsToUsd, formatCredits } from "@shared/tripo.ts";
import { generations, useGenerations, type TrackedJob } from "./generations.ts";
import "./generate-dialog.css";

/** Re-renders each second while `active`, so elapsed times tick. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function Card({
  job,
  now,
  onShow,
}: {
  job: TrackedJob;
  now: number;
  onShow(job: TrackedJob): void;
}) {
  const [collectError, setCollectError] = useState<string | null>(null);
  const Icon = job.kind === "image" ? ImageIcon : Box;
  const title = job.kind === "image" ? "Concept image" : "Tripo model";
  const seconds = jobSeconds(job, now);
  const result = job.result;
  // Only a task that stopped being waited on, or whose save failed, can be collected; one that
  // failed at Tripo has nothing to collect.
  const collectable = job.kind === "model" && job.taskId && job.collectable && !job.collected;

  async function collect(): Promise<void> {
    if (!job.taskId) return;
    setCollectError(null);
    try {
      await generations.startModel({
        packId: job.packId,
        modelId: job.target?.modelId ?? null,
        ...(job.target?.name ? { name: job.target.name } : {}),
        collectTaskId: job.taskId,
        estimateCredits: job.target?.estimateCredits ?? null,
        threadId: job.target?.threadId ?? null,
      });
      generations.dismiss(job.id);
    } catch (cause) {
      setCollectError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return (
    <div className="generation-card" data-state={job.state} role="status">
      <span className="generation-card-icon">
        {job.state === "running" ? (
          <LoaderCircle size={16} className="spin" />
        ) : job.state === "done" ? (
          <Check size={16} />
        ) : (
          <CircleAlert size={16} />
        )}
      </span>
      <div className="generation-card-body">
        <strong>
          <Icon size={13} aria-hidden="true" /> {title} · {job.label}
        </strong>
        {job.state === "running" && (
          <>
            <span>
              {job.stage}
              {job.progress !== null && job.progress > 0 ? ` · ${job.progress}%` : ""} ·{" "}
              <span className="generation-clock">{clock(seconds)}</span>
            </span>
            <div
              className="generation-bar"
              role="progressbar"
              aria-label={`${title} progress`}
              {...(job.progress !== null && job.progress > 0
                ? { "aria-valuenow": job.progress, "aria-valuemin": 0, "aria-valuemax": 100 }
                : {})}
              data-indeterminate={job.progress === null || job.progress === 0}
            >
              <i style={{ width: `${job.progress ?? 0}%` }} />
            </div>
          </>
        )}
        {job.state === "done" && result?.kind === "image" && (
          <span>
            Saved to {result.modelId ? "the model’s" : "the pack’s"} references
            {result.costUsd !== null
              ? ` · $${result.costUsd.toFixed(3).replace(/0$/, "")}`
              : ""} ·{" "}
            {clock(seconds)}
          </span>
        )}
        {job.state === "done" && result?.kind === "model" && (
          <>
            <span>
              {result.alreadySaved
                ? (result.note ?? "Already saved.")
                : `Saved as version ${result.revisionCount} · ${formatCredits(result.credits)} · $${creditsToUsd(result.credits).toFixed(2)}${result.creditsEstimated ? " (estimated)" : ""} · ${clock(seconds)}`}
            </span>
            {!result.alreadySaved && (
              <span data-checks={result.checks}>
                {result.checks === "pass"
                  ? "Automatic checks passed"
                  : result.checks === "fail"
                    ? `Checks found ${result.checkErrors.length === 1 ? "a problem" : "problems"}: ${result.checkErrors.join("; ")}`
                    : (result.checkReason ??
                      "Checks wait for Blender; start it in Settings → Connections")}
              </span>
            )}
          </>
        )}
        {job.state !== "running" && job.state !== "done" && (
          <span className="generation-error">{job.error}</span>
        )}
        {collectError && <span className="generation-error">{collectError}</span>}
        {job.spendError && (
          <span className="generation-error">
            Saved, but its cost wasn’t added to Usage: {job.spendError}
          </span>
        )}
      </div>
      <div className="generation-card-actions">
        {job.state === "running" && (
          <button
            type="button"
            className="small-button"
            title={
              job.kind === "model"
                ? "Stops waiting. Tripo can’t cancel a task, so it may still finish and be charged; you can save it later."
                : "Stops waiting for the image"
            }
            onClick={() => void generations.cancel(job.id).catch(() => undefined)}
          >
            Cancel
          </button>
        )}
        {job.state === "done" && (
          <button type="button" className="small-button" onClick={() => onShow(job)}>
            Show
          </button>
        )}
        {collectable && (
          <button type="button" className="small-button" onClick={() => void collect()}>
            Save finished task
          </button>
        )}
        {job.state !== "running" && (
          <button
            type="button"
            className="generation-dismiss"
            aria-label="Dismiss"
            onClick={() => generations.dismiss(job.id)}
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

/** The generations of the open pack: progress with elapsed time and Cancel, then the result. */
export function GenerationCards({
  packId,
  onShow,
  children,
}: {
  packId: string;
  onShow(job: TrackedJob): void;
  /** Other long runs' cards, in the same column. */
  children?: ReactNode;
}) {
  const jobs = useGenerations().filter((job) => job.packId === packId && !job.dismissed);
  const now = useNow(jobs.some((job) => job.state === "running"));
  return (
    <div className="generation-cards" aria-label="Generations">
      {jobs.map((job) => (
        <Card key={job.id} job={job} now={now} onShow={onShow} />
      ))}
      {children}
    </div>
  );
}
