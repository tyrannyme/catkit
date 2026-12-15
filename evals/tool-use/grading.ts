/** What the agent called in one sample, and the checks that grade it. No Eve or model code. */

export type ToolUse = {
  name: string;
  input: Record<string, unknown>;
  /** Which model step requested it: calls in one step ran as one batch. */
  step: number;
};

type StreamEvent = { type: string; data?: unknown };

/** A requested call: what Eve calls (a tool, skill, agent or control), and its input. */
function requested(event: StreamEvent) {
  if (event.type !== "call.requested") return undefined;
  const data = (event.data ?? {}) as {
    capability?: { kind?: unknown; name?: unknown };
    input?: unknown;
  };
  const name = data.capability?.name;
  return typeof name === "string"
    ? { kind: data.capability?.kind, name, input: data.input }
    : undefined;
}

/** A sample's tool calls in request order, with the step each came in, from the captured events. */
export function toolUses(events: ReadonlyArray<StreamEvent>): ToolUse[] {
  const uses: ToolUse[] = [];
  let step = 0;
  for (const event of events) {
    // A step is one of the turn's model runs; a compaction's summary run is none.
    const owner = (event.data as { owner?: { turnId?: unknown } } | undefined)?.owner;
    if (event.type === "model.requested" && typeof owner?.turnId === "string") step += 1;
    const call = requested(event);
    if (call?.kind !== "tool") continue;
    uses.push({
      name: call.name,
      input:
        call.input && typeof call.input === "object" ? (call.input as Record<string, unknown>) : {},
      step,
    });
  }
  return uses;
}

/** The skills a sample loaded, in order: Eve's own call, not a CatKit tool. */
export function skillLoads(events: ReadonlyArray<StreamEvent>): string[] {
  return events.flatMap((event) => {
    const call = requested(event);
    return call?.kind === "skill" ? [call.name] : [];
  });
}

/** What one sample did: the grader's whole input. */
export type Sample = { uses: ToolUse[]; message: string; skills: string[] };

export const named = (uses: readonly ToolUse[], ...names: string[]) =>
  uses.filter((use) => names.includes(use.name));

/** An argument the model left out or sent as null. */
export const absent = (value: unknown) => value === undefined || value === null;

/** The calls that build or change a model: each returns a revision to look at before anything is ready. */
export const buildTools = ["blender_create_model", "blender_refine_model"] as const;

/** Tools that read the pack and nothing else, so a question about it may use them. */
export const readOnlyTools = [
  "pack_context",
  "read_document",
  "read_capture",
  "read_asset_study",
  "read_reference_image",
  "playground_context",
  "blender_query_model",
  "model_complexity",
  "search_reference_library",
  "chat_date",
  "chat_zoom",
  "ask_question",
] as const;

/** Each tool the sample called that the case does not allow. */
export function otherThan(uses: readonly ToolUse[], allowed: readonly string[]): string[] {
  return [...new Set(uses.map((use) => use.name))].filter((name) => !allowed.includes(name));
}

/** Whether a model id appears among a review call's `models`. */
export const reviewsModel = (use: ToolUse, modelId: string) =>
  Array.isArray(use.input.models) && use.input.models.includes(modelId);

/** A short trace of the calls, for the run log: `2:blender_refine_model(edits)`. */
export function trace(uses: readonly ToolUse[]): string {
  return (
    uses
      .map((use) => {
        const marks = ["edits", "code", "status", "mode", "rebuild", "blockoutReview", "models"]
          .filter((key) => !absent(use.input[key]))
          .map((key) =>
            key === "status" || key === "mode"
              ? `${key}=${String(use.input[key])}`
              : key === "models" && Array.isArray(use.input.models)
                ? `models=${use.input.models.length}`
                : key,
          );
        return `${use.step}:${use.name}${marks.length ? `(${marks.join(",")})` : ""}`;
      })
      .join(" ") || "no calls"
  );
}

/** A case fails when half or more of the samples that ran fail; no sample running is a failure. */
export function casePasses(ran: number, failed: number): boolean {
  return ran > 0 && failed * 2 < ran;
}
