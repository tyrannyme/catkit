import { stringField, type StreamEvent } from "../shared/eve-stream.ts";
import { isTripoTool } from "../shared/tripo.ts";
import {
  INTERRUPTED_ERROR,
  INVALID_INPUT_ERROR,
  toolErrorText,
  UNAPPROVED_ERROR,
} from "./tool-error.ts";

export type ChatArtifact = {
  kind: "capture" | "reference" | "model";
  path?: string;
  referenceId?: string;
  modelId?: string;
  revisionId?: string;
  label?: string;
};

/**
 * An independent review edit_model or the review tool ran; verdict and findings
 * arrive with the result. A review call has one for the call and one per model.
 */
export type ChatReview = {
  mode: "ready" | "blockout";
  verdict?: "ready" | "revise" | "unavailable";
  defects: string[];
  reason?: string;
  reviewer?: string;
  /** The model a review call's entry is about. */
  modelId?: string;
  revisionId?: string;
  /** The verdict of an unchanged earlier review, returned without a new one. */
  carriedOver?: boolean;
  /** Meters the revision moved an approved one, whose approval it kept. */
  moved?: [number, number, number];
  /** The user skipped the reviewer; a ready verdict means only the automatic checks passed. */
  skipped?: boolean;
  images: { path: string; label: string }[];
  /** What the reviewer opened beyond what it was given: model names and views, reference names. */
  consulted?: string[];
};

export type ChatPart =
  | { type: "text"; text: string }
  | { type: "file"; filename: string }
  | {
      type: "tool";
      callId: string;
      name: string;
      state: "preparing" | "working" | "waiting" | "done" | "failed";
      /** Why a failed call failed, when the result said. */
      error?: string;
      subject?: string;
      /** How many models a bulk call (plan_models, edit_models) planned or changed. */
      count?: number;
      modelId?: string;
      /** The pack the call worked on, or copied from; another pack's is shown with the call. */
      packId?: string;
      artifact?: ChatArtifact;
      review?: ChatReview;
      /** A review call's verdict per model, in the order asked. */
      reviews?: ChatReview[];
      /** Stream times of the call's first event and its result. */
      startedAt?: string;
      endedAt?: string;
    }
  | { type: "authorization"; name: string; description: string; url?: string }
  | { type: "compaction"; state: "running" | "done" };
export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  parts: ChatPart[];
  /** The CatKit turn a user message started or steered. */
  turnId?: string;
};
export type { StreamEvent };
export { stringField };

/** A call Eve requested and hasn't settled: its result names neither the tool nor its input. */
export type OpenCall = { name: string; input?: Record<string, unknown> };

/**
 * The tool a result came from, for naming its scene change in the undo history, or
 * nothing when the stream is replaying it: it happened before the stream was opened,
 * as every past result does when a pack opens. Replayed results only reload the pack.
 */
export function liveToolName(
  event: StreamEvent,
  openedAt: number,
  call: OpenCall | undefined,
): string | undefined {
  if (event.type !== "call.settled" || replayedEvent(event, openedAt)) return undefined;
  return call?.name;
}

/** The event happened before the stream was opened: the stream is catching up on it. */
export function replayedEvent(event: StreamEvent, openedAt: number): boolean {
  const at = event.meta?.at ? Date.parse(event.meta.at) : NaN;
  return at < openedAt;
}

export function createStreamPosition(awaitingReplay = false) {
  return {
    /** The next stored line to read. */
    cursor: 0,
    /** The latest event applied; a reconnect that repeats events skips up to it. */
    last: null as { line: number; index: number } | null,
    /** The latest event line's time, which a progress record shares. */
    lastAt: undefined as string | undefined,
    /** The chat message each streaming text part writes to, by part ID. */
    drafts: new Map<string, string>(),
    /** Parts whose first delta said they are answer text, not reasoning. */
    textParts: new Set<string>(),
    awaitingReplay,
    /** Calls whose input has started streaming. */
    inputCalls: new Set<string>(),
    /** Calls requested and not yet settled. */
    calls: new Map<string, OpenCall>(),
  };
}

/** The event is at or before the latest one applied: a reconnect repeated it. */
export function seenEvent(
  position: ReturnType<typeof createStreamPosition>,
  event: StreamEvent,
): boolean {
  const at = event.meta?.position;
  if (!at) return false;
  const last = position.last;
  if (last && (at.line < last.line || (at.line === last.line && at.index <= last.index)))
    return true;
  position.last = at;
  return false;
}

/** The call a requested call event names, as the chat shows it. */
function requestedCall(data: Record<string, unknown> | undefined): OpenCall | undefined {
  const capability = record(data?.capability);
  const name = stringField(capability, "name");
  if (!name) return undefined;
  // A skill load shows as loading the skill it names.
  if (capability?.kind === "skill") return { name: "load_skill", input: { name } };
  const input = record(data?.input);
  return { name, ...(input && { input }) };
}

/**
 * Keep each requested call until it settles, and return the call an event is about. A
 * settled call is forgotten, so only calls still open are held.
 */
export function trackCall(calls: Map<string, OpenCall>, event: StreamEvent): OpenCall | undefined {
  const callId = stringField(event.data, "callId");
  if (!callId) return undefined;
  if (event.type === "call.requested") {
    const call = requestedCall(event.data);
    if (call) calls.set(callId, call);
    return call;
  }
  const call = calls.get(callId);
  if (event.type === "call.settled") calls.delete(callId);
  return call;
}

/**
 * A tool call's input streams as thousands of deltas, and the chat shows only that
 * the call is being prepared: after its first delta, the rest change nothing. Skipping
 * them keeps a long session's replay from walking the whole chat once per delta.
 */
export function repeatsToolInput(
  position: ReturnType<typeof createStreamPosition>,
  event: StreamEvent,
): boolean {
  if (event.type !== "call.input") return false;
  const callId = stringField(event.data, "callId");
  if (!callId) return false;
  if (position.inputCalls.has(callId)) return true;
  position.inputCalls.add(callId);
  return false;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function shortString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 160 ? value : undefined;
}

function bulkCount(name: string | undefined, input: Record<string, unknown> | undefined) {
  if (name === "plan_models" && Array.isArray(input?.models)) return input.models.length;
  if (name !== "edit_models" || !Array.isArray(input?.edits)) return undefined;
  const ids = input.edits.flatMap((edit) => record(edit)?.modelIds);
  return new Set(ids.flatMap((list) => (Array.isArray(list) ? list : []))).size;
}

function toolSubject(name: string | undefined, input: Record<string, unknown> | undefined) {
  if (name === "load_skill") return shortString(input?.skill ?? input?.name);
  // Eve's lookup of a tool kept out of the tool list: what it searched for.
  if (name === "eve__search") return shortString(input?.query);
  if (name === "project_palette") return shortString(record(input?.palette)?.name);
  if (name === "read_asset_study") return shortString(input?.topic);
  if (name === "add_sample_model") return shortString(input?.file)?.replace(/\.glb$/i, "");
  if (
    name === "plan_model" ||
    name === "generate_reference_image" ||
    name === "manage_playground_scene" ||
    name === "generate_3d_model"
  )
    return shortString(input?.name);
  if (name === "ground_playground") {
    const count = Array.isArray(input?.objectIds) ? input.objectIds.length : 0;
    return count ? `${count} ${count === 1 ? "object" : "objects"}` : "all scene objects";
  }
  if (name === "edit_model") return shortString(input?.name);
  const count = bulkCount(name, input);
  if (count) return `${count} ${count === 1 ? "model" : "models"}`;
  if (name === "arrange_playground") {
    const additions = Array.isArray(input?.additions) ? input.additions.length : 0;
    const updates = Array.isArray(input?.updates) ? input.updates.length : 0;
    const duplicates = Array.isArray(input?.duplicates) ? input.duplicates.length : 0;
    const placements = additions + duplicates;
    if (placements) return `${placements} ${placements === 1 ? "piece" : "pieces"}`;
    if (updates) return `${updates} ${updates === 1 ? "piece" : "pieces"}`;
    const settings = [
      ["terrain", "terrain"],
      ["environment", "lighting"],
      ["lights", "local lights"],
      ["water", "water"],
      ["postprocessing", "postprocessing"],
      ["particles", "particles"],
    ]
      .filter(([key]) => input?.[key!] !== undefined)
      .map(([, label]) => label);
    if (settings.length) return settings.join(", ");
  }
  if (name === "capture_playground") {
    const width = input?.width;
    const height = input?.height;
    if (typeof width === "number" && typeof height === "number") return `${width} × ${height}`;
  }
  if (name === "set_playground_camera") {
    if (input?.focusObjectId) return "subject focus";
    if (input?.frameAll) return "whole scene";
    if (Array.isArray(input?.frameObjectIds))
      return `${input.frameObjectIds.length} selected objects`;
    if (typeof input?.view === "string") return `${input.view} view`;
    if (typeof input?.projection === "string") return `${input.projection} view`;
  }
  return undefined;
}

function resultArtifact(
  name: string | undefined,
  output: Record<string, unknown> | undefined,
  modelId: string | undefined,
): ChatArtifact | undefined {
  if (name === "capture_playground") {
    const path = shortString(output?.path);
    return path?.startsWith("captures/")
      ? { kind: "capture" as const, path, label: "Scene capture" }
      : undefined;
  }
  if (name === "read_capture") {
    const path = shortString(output?.path);
    return path ? { kind: "capture" as const, path, label: "Capture" } : undefined;
  }
  if (name === "read_reference_image") {
    const referenceId = shortString(output?.referenceId);
    const label = shortString(output?.name);
    return referenceId
      ? { kind: "reference" as const, referenceId, ...(label ? { label } : {}) }
      : undefined;
  }
  if (name === "generate_reference_image" || name === "save_as_reference") {
    const path = shortString(output?.path);
    const referenceId = shortString(output?.referenceId);
    if (!path && !referenceId) return undefined;
    return {
      kind: "reference" as const,
      ...(path ? { path } : {}),
      ...(referenceId ? { referenceId } : {}),
      label: shortString(output?.name) ?? "Generated image",
    };
  }
  if (
    name === "blender_create_model" ||
    name === "blender_refine_model" ||
    name === "generate_3d_model" ||
    name === "process_3d_model" ||
    name === "polyhaven_import_model" ||
    name === "add_sample_model"
  ) {
    const id = shortString(output?.modelId ?? output?.id) ?? modelId;
    const revisionId = shortString(output?.revisionId);
    const label = shortString(output?.name);
    return id
      ? {
          kind: "model" as const,
          modelId: id,
          ...(revisionId ? { revisionId } : {}),
          ...(label ? { label } : {}),
        }
      : undefined;
  }
  return undefined;
}

function boundedText(value: unknown, limit: number): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : undefined;
}

/** Verdict, findings and images of one review result. */
function readReview(
  mode: ChatReview["mode"],
  result: Record<string, unknown>,
  shared: Pick<ChatReview, "reviewer" | "consulted"> = {},
): ChatReview {
  const verdict =
    result.verdict === "ready" || result.verdict === "revise" || result.verdict === "unavailable"
      ? result.verdict
      : undefined;
  const defects = Array.isArray(result.defects)
    ? result.defects.flatMap((item) => boundedText(item, 1200) ?? []).slice(0, 40)
    : [];
  const images = Array.isArray(result.images)
    ? result.images
        .flatMap((item, index) => {
          const image = record(item);
          const path = shortString(image?.path);
          return path
            ? [{ path, label: boundedText(image?.label, 120) ?? `Render ${index + 1}` }]
            : [];
        })
        .slice(0, 24)
    : [];
  const reason = boundedText(result.reason, 1200);
  const reviewer = shortString(result.reviewer) ?? shared.reviewer;
  const modelId = shortString(result.modelId);
  const revisionId = shortString(result.revisionId);
  const consulted = Array.isArray(result.consulted)
    ? result.consulted
        .flatMap((item) => {
          const entry = record(item);
          const name = boundedText(entry?.name, 120);
          const view = entry?.view === "sheet" ? undefined : shortString(entry?.view);
          return name ? [view ? `${name} (${view})` : name] : [];
        })
        .slice(0, 12)
    : (shared.consulted ?? []);
  return {
    mode,
    ...(verdict ? { verdict } : {}),
    defects,
    ...(reason ? { reason } : {}),
    ...(reviewer ? { reviewer } : {}),
    ...(modelId ? { modelId } : {}),
    ...(revisionId ? { revisionId } : {}),
    ...(result.carriedOver === true ? { carriedOver: true } : {}),
    ...(Array.isArray(result.moved) &&
    result.moved.length === 3 &&
    result.moved.every((value) => typeof value === "number" && Number.isFinite(value))
      ? { moved: result.moved as [number, number, number] }
      : {}),
    ...(result.skipped === true ? { skipped: true } : {}),
    images,
    ...(consulted.length ? { consulted } : {}),
  };
}

export function toolReview(
  name: string | undefined,
  input: Record<string, unknown> | undefined,
  output: Record<string, unknown> | undefined,
): ChatReview | undefined {
  if (name === "review") {
    const mode = input?.mode === "blockout" ? "blockout" : "ready";
    if (!output) return { mode, defects: [], images: [] };
    // The call's verdict sums up its models; family findings are the call's own.
    const verdicts = (toolReviews(name, input, output) ?? []).map((item) => item.verdict);
    const verdict = verdicts.every((item) => item === "unavailable")
      ? "unavailable"
      : verdicts.includes("revise")
        ? "revise"
        : "ready";
    return { ...readReview(mode, { ...output, defects: output.family }), verdict };
  }
  if (name !== "edit_model") return undefined;
  const mode =
    input?.blockoutReview === true || output?.blockoutReview
      ? "blockout"
      : input?.status === "ready" || output?.readyReview
        ? "ready"
        : undefined;
  if (!mode) return undefined;
  const result = record(mode === "blockout" ? output?.blockoutReview : output?.readyReview);
  return result ? readReview(mode, result) : { mode, defects: [], images: [] };
}

/**
 * A review call's models: placeholders from its input while it runs, then each
 * verdict with its own renders and the images every model shared.
 */
export function toolReviews(
  name: string | undefined,
  input: Record<string, unknown> | undefined,
  output: Record<string, unknown> | undefined,
): ChatReview[] | undefined {
  if (name !== "review") return undefined;
  const mode = input?.mode === "blockout" ? "blockout" : "ready";
  if (!output || !Array.isArray(output.reviews))
    return Array.isArray(input?.models)
      ? input.models
          .flatMap((id) => shortString(id) ?? [])
          .slice(0, 12)
          .map((modelId) => ({ mode, modelId, defects: [], images: [] }))
      : undefined;
  const call = readReview(mode, output);
  const images = Array.isArray(output.images) ? output.images.map(record) : [];
  return output.reviews.slice(0, 12).flatMap((item) => {
    const entry = record(item);
    const modelId = shortString(entry?.modelId);
    if (!entry || !modelId) return [];
    // Its own renders, then the references and opened images every judged model shared;
    // a carried-over verdict saw none of them.
    if (entry.carriedOver === true)
      return [
        readReview(
          mode,
          { ...entry, images: [] },
          call.reviewer ? { reviewer: call.reviewer } : {},
        ),
      ];
    const seen = images.filter((image) => !image?.modelId || image.modelId === modelId);
    return [readReview(mode, { ...entry, images: seen }, call)];
  });
}

/** Outcomes of a call that ended without running to completion. */
const unfinished = new Set(["rejected", "interrupted", "abandoned"]);

function failedToolResult(
  data: Record<string, unknown> | undefined,
  output: Record<string, unknown> | undefined,
): boolean {
  // `failed` is the tool's own error result; the others never finished.
  if (data?.outcome === "failed" || unfinished.has(String(data?.outcome))) return true;
  // A tool-owned failure envelope carries the verdict of an otherwise completed call.
  if (output) {
    if (output.isError === true || output.ok === false || output.success === false) return true;
    if (output.status === "error" || output.status === "failed") return true;
    if (output.ok === true || output.success === true) return false;
    const error = output.error;
    return (typeof error === "string" && error.length > 0) || record(error) !== undefined;
  }
  return false;
}

export function updateAssistantText(
  messages: ChatMessage[],
  id: string,
  text: string,
  append: boolean,
): ChatMessage[] {
  if (!messages.some((message) => message.id === id)) {
    return [...messages, { id, role: "assistant", parts: [{ type: "text", text }] }];
  }
  return messages.map((message) => {
    if (message.id !== id) return message;
    const textIndex = message.parts.findIndex((part) => part.type === "text");
    const parts = [...message.parts];
    const previous = parts[textIndex];
    const next: ChatPart = {
      type: "text",
      text: append && previous?.type === "text" ? previous.text + text : text,
    };
    if (textIndex < 0) parts.push(next);
    else parts[textIndex] = next;
    return { ...message, parts };
  });
}

/** The calls `settleWorkingTools` would close without a result, by tool name. */
export function workingToolNames(messages: ChatMessage[], keepWaiting = false): string[] {
  const names = new Set<string>();
  for (const message of messages)
    for (const part of message.parts)
      if (
        part.type === "tool" &&
        (part.state === "preparing" ||
          part.state === "working" ||
          (part.state === "waiting" && !keepWaiting))
      )
        names.add(part.name);
  return [...names];
}

/**
 * Mark calls that will never get a result as failed. A completed turn keeps
 * calls waiting for approval, since an approval also ends the turn; a call still
 * preparing when a turn completes never ran, as its input didn't pass validation.
 */
export function settleWorkingTools(messages: ChatMessage[], keepWaiting = false): ChatMessage[] {
  return mapParts(messages, (part) =>
    part.type === "tool" &&
    (part.state === "preparing" ||
      part.state === "working" ||
      (part.state === "waiting" && !keepWaiting))
      ? {
          ...part,
          state: "failed",
          error:
            part.state === "preparing" && keepWaiting
              ? INVALID_INPUT_ERROR
              : part.state === "waiting"
                ? UNAPPROVED_ERROR
                : INTERRUPTED_ERROR,
        }
      : part,
  );
}

/**
 * Map every part, keeping each message, and the list itself, when none of its
 * parts changed. The chat skips rendering what kept its identity, and a stream
 * event that changes nothing visible, such as most tool input deltas, renders nothing.
 */
function mapParts(messages: ChatMessage[], update: (part: ChatPart) => ChatPart): ChatMessage[] {
  let changed = false;
  const next = messages.map((message) => {
    let partsChanged = false;
    const parts = message.parts.map((part) => {
      const updated = update(part);
      if (updated === part || sameFields(updated, part)) return part;
      partsChanged = true;
      return updated;
    });
    if (!partsChanged) return message;
    changed = true;
    return { ...message, parts };
  });
  return changed ? next : messages;
}

function sameFields(a: object, b: object): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => (a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key])
  );
}

export function completeAssistantText(
  messages: ChatMessage[],
  draftId: string | null,
  id: string,
  text: string,
): ChatMessage[] {
  if (!draftId || !messages.some((message) => message.id === draftId)) {
    return updateAssistantText(messages, id, text, false);
  }
  // Persisted text can already contain this completion during stream replay.
  const withoutDuplicate = messages.filter(
    (message) => message.id !== id || message.id === draftId,
  );
  return updateAssistantText(withoutDuplicate, draftId, text, false).map((message) =>
    message.id === draftId ? { ...message, id } : message,
  );
}

const callEvents = new Set(["call.input", "call.requested", "call.progress", "call.settled"]);

/**
 * Project a call event of the durable Eve stream onto the chat. A result carries neither
 * the tool nor its input, so `call` is what its request said; a request reads its own.
 */
export function updateToolMessages(
  messages: ChatMessage[],
  event: StreamEvent,
  call: OpenCall | undefined = event.type === "call.requested"
    ? requestedCall(event.data)
    : undefined,
): ChatMessage[] {
  const data = event.data;
  const callId = stringField(data, "callId");
  if (!callId || !callEvents.has(event.type)) return messages;
  const at = shortString(event.meta?.at);
  let next = messages;
  const name = call?.name ?? (event.type === "call.input" ? stringField(data, "name") : undefined);
  const input = call?.input;
  const output = event.type === "call.settled" ? record(data?.output) : undefined;
  const subject = toolSubject(name, input) ?? shortString(output?.name);
  const count = bulkCount(name, input);
  const modelId = shortString(input?.modelId ?? output?.modelId);
  const packId = shortString(input?.fromPackId ?? input?.packId);
  const review = toolReview(name, input, output);
  const reviews = toolReviews(name, input, output);
  const failed = event.type === "call.settled" && failedToolResult(data, output);
  const rejected = data?.outcome === "rejected";
  const error = failed
    ? (toolErrorText(data, undefined, data?.output, rejected) ??
      (unfinished.has(String(data?.outcome)) ? INTERRUPTED_ERROR : undefined))
    : undefined;
  const state =
    event.type === "call.settled"
      ? failed
        ? "failed"
        : "done"
      : event.type === "call.input"
        ? "preparing"
        : "working";
  let found = false;
  next = mapParts(next, (part) => {
    if (part.type !== "tool" || part.callId !== callId) return part;
    found = true;
    // A replayed input must not undo an already settled result.
    return ((state === "preparing" || state === "working") &&
      (part.state === "done" || part.state === "failed")) ||
      (state === "preparing" && part.state === "working")
      ? part
      : (() => {
          const nextSubject = subject ?? part.subject;
          const nextModelId = modelId ?? part.modelId;
          const settled = review?.verdict || !part.review;
          const nextReview = settled ? review : part.review;
          const nextReviews = settled ? reviews : part.reviews;
          const artifact =
            state === "done"
              ? (resultArtifact(name ?? part.name, output, nextModelId) ?? part.artifact)
              : part.artifact;
          // A result replaces what an interruption said about the call.
          const { error: _earlier, ...settledPart } = part;
          return {
            ...settledPart,
            name: name ?? part.name,
            state,
            ...(error ? { error } : {}),
            ...(nextSubject ? { subject: nextSubject } : {}),
            ...((count ?? part.count) ? { count: count ?? part.count } : {}),
            ...(nextModelId ? { modelId: nextModelId } : {}),
            ...((packId ?? part.packId) ? { packId: packId ?? part.packId } : {}),
            ...(artifact ? { artifact } : {}),
            ...(nextReview ? { review: nextReview } : {}),
            ...(nextReviews ? { reviews: nextReviews } : {}),
            ...(!part.startedAt && at ? { startedAt: at } : {}),
            ...(at && (state === "done" || state === "failed") ? { endedAt: at } : {}),
          };
        })();
  });
  if (!found) {
    next = [
      ...next,
      {
        id: `tool:${callId}`,
        role: "assistant",
        parts: [
          {
            type: "tool",
            callId,
            name: name ?? "unknown",
            state,
            ...(error ? { error } : {}),
            ...(subject ? { subject } : {}),
            ...(count ? { count } : {}),
            ...(modelId ? { modelId } : {}),
            ...(packId ? { packId } : {}),
            ...(state === "done" && resultArtifact(name, output, modelId)
              ? { artifact: resultArtifact(name, output, modelId)! }
              : {}),
            ...(review ? { review } : {}),
            ...(reviews ? { reviews } : {}),
            ...(at ? { startedAt: at } : {}),
            ...(at && (state === "done" || state === "failed") ? { endedAt: at } : {}),
          },
        ],
      },
    ];
  }
  return next;
}

/** Eve summarizes older history when the context fills; show where that happened. */
export function updateCompactionMessages(
  messages: ChatMessage[],
  event: StreamEvent,
): ChatMessage[] {
  if (event.type !== "context.started" && event.type !== "context.settled") return messages;
  const changeId = stringField(event.data, "changeId");
  if (!changeId || event.data?.kind !== "compaction") return messages;
  const id = `compaction:${changeId}`;
  const state = event.type === "context.settled" ? "done" : "running";
  if (!messages.some((message) => message.id === id))
    return [...messages, { id, role: "assistant", parts: [{ type: "compaction", state }] }];
  if (state === "running") return messages;
  return messages.map((message) =>
    message.id === id ? { ...message, parts: [{ type: "compaction", state: "done" }] } : message,
  );
}

/** The reported cost of a finished paid generation, if this settled call is one. */
export function generationCost(event: StreamEvent, call: OpenCall | undefined) {
  if (event.type !== "call.settled") return undefined;
  const callId = stringField(event.data, "callId");
  const toolName = call?.name;
  const fields = record(event.data?.output);
  const costUsd = fields?.costUsd;
  if (!callId || typeof costUsd !== "number" || !Number.isFinite(costUsd)) return undefined;
  if (toolName === "generate_reference_image")
    return { callId, costUsd, kind: "image" as const, credits: undefined };
  if (!toolName || !isTripoTool(toolName)) return undefined;
  const credits = fields?.credits;
  return {
    callId,
    costUsd,
    kind: "model3d" as const,
    credits: typeof credits === "number" && Number.isFinite(credits) ? credits : undefined,
  };
}
