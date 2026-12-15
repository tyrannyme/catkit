import type { Pack, PlaygroundScene } from "@shared/pack.ts";
import { coalesced } from "./coalesced.ts";

export type Edit = (scene: PlaygroundScene) => PlaygroundScene;
/**
 * Who made a change the history finds on disk: its label and, for an agent's turn, a
 * key. Consecutive changes with the same key are one step, so one Ctrl Z takes back a
 * whole turn.
 */
export type ChangeSource = { label: string; key?: string | undefined };
/** `parts` are the labels of the changes a step holds, one unless merged. */
type Entry = {
  before: PlaygroundScene;
  after: PlaygroundScene;
  parts: string[];
  key?: string | undefined;
};
/** The labels of the steps Ctrl Z and Ctrl Shift Z would take, or null. */
export type HistoryStatus = { undo: string | null; redo: string | null; busy: boolean };

export const outsideEditLabel = "Outside edit";
const outside: ChangeSource = { label: outsideEditLabel };
const limit = 50;

/**
 * A scene's undo history. Every write is serialized, so rapid edits and undo cannot
 * overwrite each other, and every write checks that the saved scene is still the one
 * it started from (`save(expected, next)` refuses otherwise).
 *
 * Changes made elsewhere (the agent, Claude Code, another view) are steps too: when
 * the history finds the saved scene differs from the last one it saw, it records that
 * difference as a step of its own before going on, named by the source `observe` was
 * given. Undo then takes back the latest change, whoever made it, and an outside
 * change clears redo just as a new edit does. `describe` names a step from its parts.
 */
export function createSceneHistory(
  load: () => Promise<PlaygroundScene>,
  save: (expected: PlaygroundScene, next: PlaygroundScene) => Promise<void>,
  onStatus: (status: HistoryStatus) => void,
  describe: (parts: readonly string[]) => string = (parts) => parts.at(-1)!,
) {
  const undo: Entry[] = [];
  const redo: Entry[] = [];
  // The scene as this history last saw it saved; null until it has looked.
  let known: PlaygroundScene | null = null;
  let queue = Promise.resolve();
  let pending = 0;
  const label = (entry: Entry | undefined) => (entry ? describe(entry.parts) : null);
  const notify = () =>
    onStatus({
      undo: label(undo.at(-1)),
      redo: label(redo.at(-1)),
      busy: pending > 0,
    });
  const run = async <T>(action: () => Promise<T>): Promise<T> => {
    pending += 1;
    notify();
    const result = queue.then(action);
    queue = result.then(
      () => {},
      () => {},
    );
    try {
      return await result;
    } finally {
      pending -= 1;
      notify();
    }
  };
  const matches = (a: PlaygroundScene, b: PlaygroundScene) =>
    a === b || JSON.stringify(a) === JSON.stringify(b);
  const push = (entry: Entry) => {
    undo.push(entry);
    if (undo.length > limit) undo.shift();
    redo.length = 0;
  };
  /** Records what changed elsewhere since the history last looked; true if anything had. */
  const catchUp = (current: PlaygroundScene, source: ChangeSource = outside) => {
    const before = known;
    known = current;
    if (!before || matches(before, current)) return false;
    const top = undo.at(-1);
    // The same turn again, with nothing else in between: the step grows.
    if (source.key && top?.key === source.key && matches(top.after, before)) {
      top.after = current;
      top.parts.push(source.label);
      if (matches(top.before, top.after)) undo.pop();
      redo.length = 0;
    } else push({ before, after: current, parts: [source.label], key: source.key });
    return true;
  };
  const travel = (backwards: boolean) =>
    run(async () => {
      const current = await load();
      const changed = catchUp(current);
      const from = backwards ? undo : redo;
      const entry = from.at(-1);
      if (!entry) {
        if (changed && !backwards)
          throw new Error("The scene changed elsewhere, so there is nothing to redo.");
        return null;
      }
      const target = backwards ? entry.before : entry.after;
      known = target;
      try {
        await save(current, target);
      } catch (cause) {
        // Changed again meanwhile: that change is a step now, and trying again takes it back.
        const now = await load().catch(() => current);
        known = current;
        if (!matches(now, current)) {
          catchUp(now);
          throw new Error("The scene changed just then. Try again.");
        }
        // The store refuses the step (its scene names a model or HDRI since removed), so
        // nothing behind it can be reached either: that side's history goes, the other stays.
        from.length = 0;
        const way = backwards ? "undo" : "redo";
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new Error(
          `That ${way} step can't be applied, so ${way} history was cleared. ${reason}`,
        );
      }
      from.pop();
      (backwards ? redo : undo).push(entry);
      return label(entry);
    });
  return {
    /** Applies `change` to the saved scene as one step called `label`. */
    edit: (change: Edit, label = "Scene edit") =>
      run(async () => {
        let before = await load();
        catchUp(before);
        for (let attempt = 1; ; attempt += 1) {
          const after = change(structuredClone(before));
          if (matches(before, after)) return;
          // Known before the save lands, so the reload it causes isn't an outside step.
          known = after;
          try {
            await save(before, after);
            push({ before, after, parts: [label] });
            return;
          } catch (cause) {
            known = before;
            // A change elsewhere landed first: it becomes its own step and this edit,
            // a pure function of the scene, is made again on top of it.
            const now = await load().catch(() => before);
            if (attempt >= 3 || matches(now, before)) throw cause;
            catchUp(now);
            before = now;
          }
        }
      }),
    /** Takes back the latest step; resolves to its label, or null with nothing to undo. */
    undo: () => travel(true),
    /** Puts the last undone step back; resolves to its label. */
    redo: () => travel(false),
    /**
     * The scene as it is now saved, for example after a reload. A change from what the
     * history last saw becomes a step made by `source`, checked against the saved scene.
     */
    observe(scene: PlaygroundScene, source: ChangeSource = outside) {
      if (!known) {
        known = scene;
        return Promise.resolve();
      }
      if (matches(known, scene)) return Promise.resolve();
      return run(async () => {
        // Named by `source` only if nothing else has changed since its read; a later
        // change elsewhere must not join this tool's step, or its turn's.
        const current = await load();
        catchUp(current, matches(current, scene) ? source : outside);
      }).catch(() => {});
    },
  };
}

/** "Agent: arrange playground", for a step a tool such as `arrange_playground` made. */
export function toolEditLabel(tool: string | undefined): string {
  // The user undid or redid a whole agent turn from the chat.
  if (tool === "undo_turn") return "Undo turn";
  if (tool === "redo_turn") return "Redo turn";
  return tool ? `Agent: ${tool.replaceAll("_", " ")}` : outsideEditLabel;
}

/**
 * A step's name from the changes it holds. One agent turn is one step, named after its
 * tools: "Agent: arrange playground ×3, ground playground".
 */
export function describeStep(parts: readonly string[]): string {
  if (parts.length === 1 || !parts.every((part) => part.startsWith("Agent: ")))
    return parts.at(-1)!;
  const tools = new Map<string, number>();
  for (const part of parts) {
    const tool = part.slice("Agent: ".length);
    tools.set(tool, (tools.get(tool) ?? 0) + 1);
  }
  return `Agent: ${[...tools].map(([tool, count]) => (count > 1 ? `${tool} ×${count}` : tool)).join(", ")}`;
}

/**
 * The open pack's reads, shared by a burst of tool results. A read serves every request
 * made before it started, as `coalesced` does, so a burst costs about two reads rather
 * than one per result. Before `show` gets a read, it is checked for scene changes named
 * after the latest tool that asked for it, or as an outside edit when the tools came
 * from different turns; a tool that changed nothing leaves nothing
 * behind to name a later change. A request with no source names nothing.
 *
 * A `background` request (a tool result, another conversation) has no one waiting on
 * it: `show` is told when every request a read serves was one, so it can render the
 * read without blocking the viewport.
 */
export function namedReads(
  read: () => Promise<Pack>,
  observe: (pack: Pack, source?: ChangeSource) => void,
  show: (pack: Pack, background: boolean) => void,
): (source?: ChangeSource, background?: boolean) => Promise<void> {
  const asked: ChangeSource[] = [];
  let waiting = false;
  const run = coalesced(async () => {
    const sources = asked.splice(0);
    const background = !waiting;
    waiting = false;
    const pack = await read();
    // Results from different turns (two conversations, or Eve and Claude Code) can't
    // tell whose change the read holds: it is no one turn's step.
    const mixed = new Set(sources.map((source) => source.key)).size > 1;
    observe(pack, mixed ? undefined : sources.at(-1));
    show(pack, background);
  });
  return (source, background = false) => {
    if (source) asked.push(source);
    if (!background) waiting = true;
    return run();
  };
}

/** Whether a step's label says the agent or something outside the Scene view made it. */
export function madeElsewhere(label: string): boolean {
  return label === outsideEditLabel || label.startsWith("Agent: ");
}
