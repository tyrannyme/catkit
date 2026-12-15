import type { Pack } from "@shared/pack.ts";
import type { ToolPart } from "./chat-activity.ts";
import { familyRows } from "./model-families.ts";

/** Where one model's review stands; gated "CatKit checks" failures count as revise. */
export type ReviewStatus = "running" | "ready" | "revise" | "unavailable" | "reviewed";

export type ReviewEntry = {
  /** The reviewed model, or the call when the model is unknown. */
  key: string;
  name: string;
  status: ReviewStatus;
  tool: ToolPart;
};

export type ReviewRow = {
  /** Shared name part, such as "White" for "White Rook"; null for an ungrouped grid. */
  family: string | null;
  items: { entry: ReviewEntry; label: string }[];
};

const checksReviewer = "CatKit checks";

export function reviewStatus(tool: ToolPart): ReviewStatus {
  if (tool.state === "failed") return "unavailable";
  if (tool.state !== "done") return "running";
  return tool.review?.verdict ?? "reviewed";
}

/**
 * One part per reviewed model: an edit_model review as it is, and each model of a
 * review call as a part of its own that shares the call's state and times.
 */
export function modelReviewParts(tools: readonly ToolPart[]): ToolPart[] {
  return tools.flatMap((tool) => {
    if (!tool.reviews) return tool.review ? [tool] : [];
    const { reviews, ...call } = tool;
    return reviews.map((review, index) => ({
      ...call,
      callId: `${tool.callId}:${review.modelId ?? index}`,
      ...(review.modelId ? { modelId: review.modelId } : {}),
      review,
    }));
  });
}

/**
 * One entry per reviewed model, in the order models were first reviewed. A model
 * reviewed again in the same batch shows its latest review.
 */
export function reviewEntries(tools: readonly ToolPart[], pack: Pack): ReviewEntry[] {
  const entries = new Map<string, ReviewEntry>();
  for (const tool of modelReviewParts(tools)) {
    const modelName = tool.modelId && pack.models.find((model) => model.id === tool.modelId)?.name;
    const key = tool.modelId ?? tool.callId;
    entries.set(key, {
      key,
      name: tool.subject ?? modelName ?? "Model",
      status: reviewStatus(tool),
      tool,
    });
  }
  return [...entries.values()];
}

export function reviewCounts(entries: readonly ReviewEntry[]) {
  const count = (status: ReviewStatus) => entries.filter((entry) => entry.status === status).length;
  return {
    ready: count("ready"),
    /** Ready because the user skipped the reviewer, not because it approved. */
    skipped: entries.filter((entry) => entry.status === "ready" && entry.tool.review?.skipped)
      .length,
    revise: count("revise"),
    running: count("running"),
    unavailable: count("unavailable"),
    total: entries.length,
  };
}

/** Once every review is in, open the first model that needs changes, else the first that couldn't be reviewed. */
export function defaultReviewSelection(entries: readonly ReviewEntry[]): string | null {
  if (entries.some((entry) => entry.status === "running")) return null;
  return (
    entries.find((entry) => entry.status === "revise")?.key ??
    entries.find((entry) => entry.status === "unavailable")?.key ??
    null
  );
}

/** Reviewer models named in the batch; the automatic checks only when nothing else reviewed. */
export function reviewerLabels(entries: readonly ReviewEntry[]): string[] {
  const names = [...new Set(entries.flatMap((entry) => entry.tool.review?.reviewer ?? []))];
  const models = names.filter((name) => name !== checksReviewer);
  return models.length ? models : names;
}

/** Wall time from the first review call to the last result, once all have finished. */
export function reviewElapsedMs(entries: readonly ReviewEntry[]): number | undefined {
  let start = Infinity;
  let end = -Infinity;
  for (const { tool, status } of entries) {
    if (status === "running") return undefined;
    const started = Date.parse(tool.startedAt ?? "");
    const ended = Date.parse(tool.endedAt ?? "");
    if (!Number.isFinite(started) || !Number.isFinite(ended)) return undefined;
    start = Math.min(start, started);
    end = Math.max(end, ended);
  }
  return end >= start ? end - start : undefined;
}

/**
 * Rows by family when every name splits the same way into one shared family, or
 * into several averaging two or more models each; otherwise one wrapping row.
 */
export function reviewRows(entries: readonly ReviewEntry[]): ReviewRow[] {
  return familyRows(entries, (entry) => entry.name).map(({ family, items }) => ({
    family,
    items: items.map(({ item, label }) => ({ entry: item, label })),
  }));
}
