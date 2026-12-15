import type { ChatMessage, ChatPart } from "./eve-chat-state.ts";
import { withoutCompactionSummary } from "../shared/compaction-summary.ts";
import type { Pack, PackModel } from "@shared/pack.ts";
import { automaticFollowUpPrefix } from "../shared/chat-continuation.ts";

export type ToolPart = Extract<ChatPart, { type: "tool" }>;
export type ChatBlock =
  | { type: "message"; id: string; role: ChatMessage["role"]; parts: ChatPart[]; turnId?: string }
  | { type: "activity"; id: string; tools: ToolPart[] }
  | { type: "compaction"; id: string; state: "running" | "done" };

const toolLabels: Record<string, string> = {
  pack_context: "Reading pack",
  list_models: "Listing models",
  pack_module: "Editing pack module",
  import_from_pack: "Copying from another pack",
  save_style: "Updating style",
  project_palette: "Reading project palette",
  prepare_release: "Checking the release",
  read_asset_study: "Studying low-poly construction",
  save_work_checkpoint: "Saving progress",
  plan_model: "Adding model",
  edit_model: "Updating model",
  plan_models: "Adding models",
  edit_models: "Updating models",
  review: "Reviewing models",
  add_sample_model: "Adding sample model",
  arrange_playground: "Arranging playground",
  ground_playground: "Placing objects on terrain",
  manage_playground_scene: "Editing scene",
  blender_create_model: "Building model in Blender",
  blender_refine_model: "Refining model in Blender",
  blender_inspect_model: "Inspecting model in Blender",
  blender_query_model: "Reading model in Blender",
  model_complexity: "Measuring model complexity",
  play_model_clips: "Playing clips",
  playground_context: "Inspecting playground",
  capture_playground: "Capturing playground",
  set_playground_camera: "Positioning camera",
  read_capture: "Viewing capture",
  read_reference_image: "Viewing reference image",
  read_document: "Reading document",
  load_skill: "Loading skill",
  todo: "Updating plan",
  generate_reference_image: "Generating reference image",
  save_as_reference: "Saving reference",
  generate_3d_model: "Generating 3D model with Tripo",
  process_3d_model: "Processing model with Tripo",
  polyhaven_search: "Searching Poly Haven",
  polyhaven_download: "Downloading from Poly Haven",
  polyhaven_import_model: "Importing from Poly Haven",
  web_search: "Searching the web",
  ask_question: "Asking a question",
  save_pack_note: "Saving pack note",
  remove_pack_note: "Removing pack note",
};

export function toolLabel(tool: ToolPart, pack: Pack): string {
  const modelName = tool.modelId && pack.models.find((model) => model.id === tool.modelId)?.name;
  const subject = tool.subject ?? modelName;
  if (tool.reviews) {
    const models = `${tool.reviews.length} ${tool.reviews.length === 1 ? "model" : "models"}`;
    const target = tool.review?.mode === "blockout" ? `blockouts of ${models}` : models;
    if (tool.state === "failed") return `Review of ${target} failed`;
    return tool.state === "done" ? `Reviewed ${target}` : `Reviewer checking ${target}…`;
  }
  if (tool.review) return reviewLabel(tool.review, tool.state, subject ?? "the model");
  if (tool.state === "preparing") {
    if (tool.name === "blender_create_model")
      return subject ? `Preparing ${subject}` : "Preparing model";
    if (tool.name === "blender_refine_model")
      return subject ? `Preparing to refine ${subject}` : "Preparing to refine model";
    if (tool.name === "arrange_playground") return "Planning scene layout";
    if (tool.name === "set_playground_camera") return "Composing camera view";
    if (tool.name === "generate_reference_image") return "Preparing reference image";
    if (tool.name === "generate_3d_model") return "Preparing 3D generation";
    if (tool.name === "process_3d_model") return "Preparing Tripo task";
    return toolLabels[tool.name] ?? tool.name.replaceAll("_", " ");
  }
  if (tool.name === "load_skill" && subject) return `Loading ${subject}`;
  if (tool.name === "plan_model" && subject) return `Planning ${subject}`;
  if (tool.name === "edit_model" && subject) return `Updating ${subject}`;
  if (tool.name === "plan_models" && subject) return `Planning ${subject}`;
  if (tool.name === "edit_models" && subject) return `Updating ${subject}`;
  if (tool.name === "add_sample_model" && subject) return `Adding ${subject}`;
  if (tool.name === "blender_create_model" && subject) return `Building ${subject}`;
  if (tool.name === "blender_refine_model" && subject) return `Refining ${subject}`;
  if (tool.name === "model_complexity" && subject) return `Measuring ${subject}`;
  if (tool.name === "play_model_clips" && subject) return `Playing ${subject}'s clips`;
  if (tool.name === "project_palette" && subject) return `Updating palette: ${subject}`;
  if (tool.name === "blender_inspect_model" && subject) return `Inspecting ${subject}`;
  if (tool.name === "arrange_playground" && subject) return `Arranging ${subject}`;
  if (tool.name === "ground_playground" && subject) return `Grounding ${subject}`;
  if (tool.name === "set_playground_camera" && subject) return `Setting camera: ${subject}`;
  if (tool.name === "manage_playground_scene" && subject) return `Setting up ${subject}`;
  if (tool.name === "capture_playground" && subject) return `Capturing scene at ${subject}`;
  if (tool.name === "generate_reference_image" && subject) return `Generating ${subject}`;
  if (tool.name === "generate_3d_model" && subject) return `Generating ${subject} with Tripo`;
  if (tool.name === "process_3d_model" && subject) return `Processing ${subject} with Tripo`;
  return toolLabels[tool.name] ?? tool.name.replaceAll("_", " ");
}

function reviewLabel(
  { mode, verdict, skipped }: NonNullable<ToolPart["review"]>,
  state: ToolPart["state"],
  name: string,
): string {
  const target = mode === "blockout" ? `the blockout of ${name}` : name;
  if (state === "failed") return `Review of ${target} failed`;
  if (skipped && verdict === "ready")
    return mode === "blockout"
      ? `Skipped the review of ${target}`
      : `Marked ${target} ready without review`;
  if (verdict === "ready") return `Reviewer approved ${target}`;
  if (verdict === "revise") return `Reviewer asked for changes to ${target}`;
  if (verdict === "unavailable") return `Couldn't review ${target}`;
  return state === "done" ? `Reviewed ${target}` : `Reviewer checking ${target}…`;
}

/**
 * The other packs a batch read or copied from, in first-seen order, and whether
 * it copied anything from each. Failed calls, such as a refused write, are left out.
 */
export function sourcePacks(
  tools: readonly ToolPart[],
  pack: Pick<Pack, "id">,
): Array<{ packId: string; copied: boolean }> {
  const found = new Map<string, boolean>();
  for (const tool of tools) {
    if (!tool.packId || tool.packId === pack.id || tool.state === "failed") continue;
    const copied = tool.name === "import_from_pack" && tool.state === "done";
    found.set(tool.packId, (found.get(tool.packId) ?? false) || copied);
  }
  return [...found].map(([packId, copied]) => ({ packId, copied }));
}

export type ToolPreview =
  | { kind: "image"; path: string; label: string }
  | { kind: "model"; model: PackModel; label?: string };

/** The image or pack model a call made or concerns, pinned to the revision it produced. */
export function toolPreview(tool: ToolPart, pack: Pack): ToolPreview | undefined {
  const artifact = tool.artifact;
  const reference = artifact?.referenceId
    ? [...pack.references, ...pack.models.flatMap((model) => model.references)].find(
        (item) => item.id === artifact.referenceId,
      )
    : undefined;
  const path = artifact?.path ?? reference?.path;
  if (path) return { kind: "image", path, label: artifact?.label ?? reference?.name ?? "Image" };
  const modelId = artifact?.modelId ?? tool.modelId;
  const found = modelId ? pack.models.find((item) => item.id === modelId) : undefined;
  if (!found) return undefined;
  const has = (id: string | null | undefined) =>
    found.revisions.some((revision) => revision.id === id);
  const pinned = artifact?.revisionId ?? tool.review?.revisionId;
  const revisionId = pinned && has(pinned) ? pinned : found.selectedRevisionId;
  if (!has(revisionId)) return undefined;
  const model =
    revisionId === found.selectedRevisionId ? found : { ...found, selectedRevisionId: revisionId };
  return { kind: "model", model, ...(artifact?.label ? { label: artifact.label } : {}) };
}

/** Merge adjacent assistant tools while keeping text, attachments and user turns in order. */
export function groupChatActivity(messages: readonly ChatMessage[]): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      blocks.push({ type: "message", ...message });
      continue;
    }
    let textBlock: Extract<ChatBlock, { type: "message" }> | undefined;
    for (const [index, raw] of message.parts.entries()) {
      const previous = blocks.at(-1);
      // Claude's server-side compaction streams its summary as text; show where it happened.
      const summary = raw.type === "text" ? withoutCompactionSummary(raw.text) : undefined;
      if (summary?.compaction) {
        textBlock = undefined;
        blocks.push({
          type: "compaction",
          id: `${message.id}:${index}:compaction`,
          state: summary.compaction,
        });
        if (!summary.text) continue;
      }
      const part: ChatPart = summary?.compaction ? { type: "text", text: summary.text } : raw;
      if (part.type === "compaction") {
        textBlock = undefined;
        blocks.push({ type: "compaction", id: message.id, state: part.state });
      } else if (part.type === "tool") {
        textBlock = undefined;
        if (previous?.type === "activity") previous.tools.push(part);
        else blocks.push({ type: "activity", id: `activity:${part.callId}`, tools: [part] });
      } else {
        const id = `${message.id}:${index}`;
        // Parts within a text segment share the original message's presentation.
        if (textBlock) {
          textBlock.parts.push(part);
        } else {
          textBlock = { type: "message", id, role: message.role, parts: [part] };
          blocks.push(textBlock);
        }
      }
    }
  }
  return blocks;
}

export function summarizeActivity(tools: readonly ToolPart[]) {
  const active = tools.filter(
    (tool) => tool.state === "preparing" || tool.state === "working" || tool.state === "waiting",
  );
  return {
    current: active.at(-1),
    activeCount: active.length,
    failed: tools.filter((tool) => tool.state === "failed").length,
    completed: tools.filter((tool) => tool.state === "done").length,
    total: tools.length,
  };
}

// What a finished batch did, counted by verb for its digest line.
const digestVerbs: Record<string, string> = {
  blender_create_model: "built",
  blender_refine_model: "refined",
  plan_model: "planned",
  edit_model: "updated",
  plan_models: "planned",
  edit_models: "updated",
  pack_module: "module edits",
  import_from_pack: "copies",
  capture_playground: "captures",
  generate_reference_image: "images",
  generate_3d_model: "3D models",
  process_3d_model: "Tripo edits",
  polyhaven_import_model: "imported",
  blender_inspect_model: "inspected",
  model_complexity: "measured",
  arrange_playground: "scene edits",
  manage_playground_scene: "scene edits",
  ground_playground: "scene edits",
  web_search: "searches",
};

export type ActivityDigest = {
  /** Up to `maxVerbs` counts, largest first, such as "18 built"; reviews count models. */
  verbs: { label: string; count: number }[];
  /** Every model the batch touched, in first-seen order. */
  models: PackModel[];
};

/** A finished batch at a glance: what it did and which models it touched. */
export function activityDigest(
  tools: readonly ToolPart[],
  pack: Pack,
  maxVerbs = 4,
): ActivityDigest {
  const counts = new Map<string, number>();
  const add = (label: string, count = 1) => counts.set(label, (counts.get(label) ?? 0) + count);
  const touched = new Map<string, PackModel>();
  const touch = (id: string | undefined) => {
    const model = id ? pack.models.find((item) => item.id === id) : undefined;
    if (model && !touched.has(model.id)) touched.set(model.id, model);
  };
  for (const tool of tools) {
    if (tool.state === "failed") continue;
    if (tool.reviews) {
      add("reviewed", tool.reviews.length);
      for (const review of tool.reviews) touch(review.modelId);
    } else if (tool.review) {
      add("reviewed");
    } else if (digestVerbs[tool.name]) {
      add(digestVerbs[tool.name]!, tool.count);
    }
    touch(tool.artifact?.modelId ?? tool.modelId);
  }
  const verbs = [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, maxVerbs);
  return { verbs, models: [...touched.values()] };
}

export type ActivityEntry = {
  key: string;
  /** The model these calls worked on; undefined for calls about the pack or the scene. */
  model?: PackModel;
  /**
   * Neighbouring single calls of the same kind, such as 30 planned models: what each
   * was about, with its model when the pack has it.
   */
  run?: { name: string; model?: PackModel | undefined }[];
  tools: ToolPart[];
};

const callKind = (tool: ToolPart) => `${tool.name}:${tool.state === "failed" ? "failed" : "ok"}`;

/**
 * Calls grouped by the model they worked on, in first-seen order. Neighbouring single
 * calls of the same kind and outcome that each name a subject share one entry; other
 * calls stay single.
 */
export function activityByModel(tools: readonly ToolPart[], pack: Pack): ActivityEntry[] {
  const merged: ActivityEntry[] = [];
  const subject = (entry: ActivityEntry) =>
    entry.tools.length === 1 ? (entry.model?.name ?? entry.tools[0]!.subject) : undefined;
  for (const entry of modelEntries(tools, pack)) {
    const name = subject(entry);
    const previous = merged.at(-1);
    const runnable = (candidate: ActivityEntry) =>
      candidate.run ? true : subject(candidate) !== undefined;
    if (
      name !== undefined &&
      previous &&
      runnable(previous) &&
      callKind(previous.tools[0]!) === callKind(entry.tools[0]!)
    ) {
      const run = previous.run ?? [{ name: subject(previous)!, model: previous.model }];
      merged[merged.length - 1] = {
        key: previous.key,
        run: [...run, { name, model: entry.model }],
        tools: [...previous.tools, ...entry.tools],
      };
      continue;
    }
    merged.push(entry);
  }
  return merged;
}

function modelEntries(tools: readonly ToolPart[], pack: Pack): ActivityEntry[] {
  const entries: ActivityEntry[] = [];
  const byModel = new Map<string, ActivityEntry>();
  for (const tool of tools) {
    const id = tool.reviews ? undefined : (tool.artifact?.modelId ?? tool.modelId);
    const model = id ? pack.models.find((item) => item.id === id) : undefined;
    if (!model) {
      entries.push({ key: tool.callId, tools: [tool] });
      continue;
    }
    const entry = byModel.get(model.id);
    if (entry) entry.tools.push(tool);
    else {
      const created: ActivityEntry = { key: `model:${model.id}`, model, tools: [tool] };
      byModel.set(model.id, created);
      entries.push(created);
    }
  }
  return entries;
}

/** "built, refined ×2, reviewed" for one model's calls. */
export function entryVerbs(tools: readonly ToolPart[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    const verb = tool.review
      ? "reviewed"
      : (digestVerbs[tool.name] ??
        toolLabels[tool.name]?.toLowerCase() ??
        tool.name.replaceAll("_", " "));
    counts.set(verb, (counts.get(verb) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([verb, count]) => (count > 1 ? `${verb} ×${count}` : verb))
    .join(", ");
}

/** The models CatKit's automatic follow-up names, when the message is one; otherwise null. */
export function followUpModels(text: string, pack: Pack): PackModel[] | null {
  if (!text.startsWith(automaticFollowUpPrefix)) return null;
  const rest = text.slice(automaticFollowUpPrefix.length);
  const end = rest.search(/ (?:is|are) still in progress/);
  const named = end < 0 ? "" : rest.slice(0, end).trim();
  const mark = (model: PackModel) => named.indexOf(`${model.name} (${model.id})`);
  const withIds = pack.models.filter((model) => mark(model) >= 0).sort((a, b) => mark(a) - mark(b));
  if (withIds.length) return withIds;
  // Rows saved before the message carried IDs list bare names.
  const names = new Set(named.split(", "));
  return pack.models
    .filter((model) => names.has(model.name))
    .sort((a, b) => named.indexOf(a.name) - named.indexOf(b.name));
}

/**
 * Where each turn's Changes card goes: after the turn's last block, before the next
 * user message that starts another turn. A steer belongs to the turn it steered, so
 * it doesn't split it. Only turns in `finished` get a card. Keyed by block ID.
 */
export function turnCardPlacement(
  blocks: readonly ChatBlock[],
  finished: ReadonlySet<string>,
): Map<string, string> {
  const placed = new Map<string, string>();
  let turn: string | undefined;
  let last: string | undefined;
  const place = () => {
    if (turn && last && finished.has(turn)) placed.set(last, turn);
  };
  for (const block of blocks) {
    if (block.type === "message" && block.role === "user" && block.turnId !== turn) {
      place();
      turn = block.turnId;
    }
    last = block.id;
  }
  place();
  return placed;
}
