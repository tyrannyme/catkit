import { readCitations, type Citation } from "./citations.ts";

/**
 * Messages typed while the agent works wait here, per thread, until the turn
 * ends. The stash holds messages set aside without sending. Only the text, its
 * citations, an already-saved annotated view and pasted images are kept; tagged references,
 * thread context and composer choices are read when the message is sent, so it
 * describes the pack as the previous turn left it.
 */
export type QueuedMessage = {
  id: string;
  text: string;
  /** Kept apart from the text so editing it keeps them; joined in when sent. */
  citations?: Citation[];
  /** An annotated view saved to the pack when the message was queued. */
  annotation?: { path: string; marks: number; context: Record<string, unknown> };
  /** Pasted images, saved to the pack's chat images when the message was queued. */
  images?: string[];
  /**
   * The send is under way: the item stays in the queue, named in the message's context
   * as `queuedId`, until Eve reports receiving that message, so a crash can't lose it.
   */
  sending?: boolean;
  /**
   * CatKit closed during the send, or the session was reset before Eve confirmed it,
   * so the message may have reached Eve. It holds the queue until Eve's echo of it
   * arrives (which removes it), the user removes it, or Resume sends it again.
   */
  maybeSent?: boolean;
};

export type MessageQueue = {
  queued: QueuedMessage[];
  stash: QueuedMessage[];
  /** Set when the user stops a turn or a queued send fails; Resume clears it. */
  held: boolean;
};

export const emptyQueue: MessageQueue = { queued: [], stash: [], held: false };

export type QueueList = "queued" | "stash";

export type QueueAction =
  | { type: "add"; item: QueuedMessage; to?: QueueList }
  /** Put a message back at the front, after a send that did not go through. */
  | { type: "restore"; item: QueuedMessage; hold: boolean }
  /** A send starts: the message stays queued until `received`. */
  | { type: "sending"; id: string }
  /** Eve has the message that was queued as `id`. */
  | { type: "received"; id: string }
  /** The send of `id` may have reached Eve, but Eve never confirmed it. */
  | { type: "maybe-sent"; id: string }
  | { type: "edit"; id: string; text: string }
  | { type: "remove"; id: string }
  | { type: "move"; id: string; index: number }
  | { type: "transfer"; id: string; to: QueueList }
  | { type: "hold" }
  | { type: "resume" };

function listOf(state: MessageQueue, id: string): QueueList | undefined {
  if (state.queued.some((item) => item.id === id)) return "queued";
  if (state.stash.some((item) => item.id === id)) return "stash";
  return undefined;
}

/** A queue is only held while it has messages, so an empty one never needs Resume. */
function settle(state: MessageQueue): MessageQueue {
  return state.held && !state.queued.length ? { ...state, held: false } : state;
}

function withoutSendMarks({ sending: _sending, maybeSent: _maybeSent, ...item }: QueuedMessage) {
  return item;
}

function withoutMaybeSent({ maybeSent: _maybeSent, ...item }: QueuedMessage): QueuedMessage {
  return item;
}

export function queueReducer(state: MessageQueue, action: QueueAction): MessageQueue {
  switch (action.type) {
    case "add": {
      const to = action.to ?? "queued";
      return { ...state, [to]: [...state[to], action.item] };
    }
    case "restore":
      return {
        ...state,
        queued: [
          withoutSendMarks(action.item),
          ...state.queued.filter((item) => item.id !== action.item.id),
        ],
        held: state.held || action.hold,
      };
    case "sending":
      return {
        ...state,
        queued: state.queued.map((item) =>
          item.id === action.id ? { ...withoutSendMarks(item), sending: true } : item,
        ),
      };
    case "received":
      return queueReducer(state, { type: "remove", id: action.id });
    case "maybe-sent":
      return {
        ...state,
        queued: state.queued.map((item) =>
          item.id === action.id ? { ...withoutSendMarks(item), maybeSent: true } : item,
        ),
      };
    case "edit": {
      const list = listOf(state, action.id);
      if (!list) return state;
      return {
        ...state,
        [list]: state[list].map((item) =>
          item.id === action.id ? { ...item, text: action.text } : item,
        ),
      };
    }
    case "remove": {
      const list = listOf(state, action.id);
      if (!list) return state;
      return settle({ ...state, [list]: state[list].filter((item) => item.id !== action.id) });
    }
    case "move": {
      const list = listOf(state, action.id);
      if (!list) return state;
      const items = [...state[list]];
      const from = items.findIndex((item) => item.id === action.id);
      const to = Math.max(0, Math.min(items.length - 1, action.index));
      if (from === to) return state;
      const [item] = items.splice(from, 1);
      items.splice(to, 0, item!);
      return { ...state, [list]: items };
    }
    case "transfer": {
      const from = listOf(state, action.id);
      if (!from || from === action.to) return state;
      const item = state[from].find((entry) => entry.id === action.id)!;
      return settle({
        ...state,
        [from]: state[from].filter((entry) => entry.id !== action.id),
        [action.to]: [...state[action.to], item],
      });
    }
    case "hold":
      return state.queued.length && !state.held ? { ...state, held: true } : state;
    case "resume":
      // Resume sends a message that may already have been sent, too.
      return state.held || state.queued.some((item) => item.maybeSent)
        ? { ...state, queued: state.queued.map(withoutMaybeSent), held: false }
        : state;
  }
}

export type TurnState = {
  status: "ready" | "streaming" | "resuming";
  /** Approval cards or questions waiting for the user. */
  pendingInputs: number;
  /** The last turn failed and the user has not resumed the queue since. */
  failed: boolean;
  /** Something local is still sending, switching threads or checking for a follow-up. */
  busy: boolean;
  /** The agent is unreachable. */
  offline: boolean;
  /** The message being edited, which must not be sent mid-edit. */
  editingId: string | null;
};

export type WaitReason =
  | "working"
  | "sending"
  | "approval"
  | "held"
  | "maybe-sent"
  | "failed"
  | "editing"
  | "offline";

export type DrainDecision =
  | { kind: "empty" }
  | { kind: "wait"; reason: WaitReason }
  | { kind: "send"; item: QueuedMessage };

/** Whether the next queued message can be sent now, one per finished turn, in order. */
export function drainDecision(queue: MessageQueue, turn: TurnState): DrainDecision {
  const next = queue.queued[0];
  if (!next) return { kind: "empty" };
  if (next.sending) return { kind: "wait", reason: "sending" };
  // Held only while it is there: its echo removing it lets the rest go.
  if (queue.queued.some((item) => item.maybeSent)) return { kind: "wait", reason: "maybe-sent" };
  if (queue.held) return { kind: "wait", reason: "held" };
  if (turn.offline) return { kind: "wait", reason: "offline" };
  if (turn.status !== "ready" || turn.busy) return { kind: "wait", reason: "working" };
  if (turn.pendingInputs) return { kind: "wait", reason: "approval" };
  if (turn.failed) return { kind: "wait", reason: "failed" };
  if (turn.editingId === next.id) return { kind: "wait", reason: "editing" };
  return { kind: "send", item: next };
}

/** Queued user messages take priority over CatKit's automatic follow-up. */
export function followUpAllowed(queue: MessageQueue): boolean {
  return queue.queued.length === 0;
}

export function waitLabel(reason: WaitReason): string {
  switch (reason) {
    case "working":
      return "Sends when this turn finishes";
    case "sending":
      return "Sending…";
    case "approval":
      return "Waiting for your approval";
    case "held":
      return "Held after the turn stopped";
    case "maybe-sent":
      return "Held: the first message may already have been sent";
    case "failed":
      return "Held after the turn failed";
    case "editing":
      return "Waiting while you edit";
    case "offline":
      return "Waiting for the agent to reconnect";
  }
}

export function queueStorageKey(packId: string, threadId: string): string {
  return `catkit.messageQueue.${packId}.${threadId}`;
}

function readItems(value: unknown): QueuedMessage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): QueuedMessage[] => {
    if (!entry || typeof entry !== "object") return [];
    const { id, text, citations, annotation, images, sending, maybeSent } = entry as Record<
      string,
      unknown
    >;
    if (typeof id !== "string" || typeof text !== "string") return [];
    const saved = annotation as QueuedMessage["annotation"] | undefined;
    const validAnnotation =
      saved &&
      typeof saved.path === "string" &&
      typeof saved.marks === "number" &&
      saved.context &&
      typeof saved.context === "object";
    const cited = readCitations(citations);
    const pasted = Array.isArray(images)
      ? images.filter((path): path is string => typeof path === "string")
      : [];
    if (!text.trim() && !validAnnotation && !cited.length && !pasted.length) return [];
    return [
      {
        id,
        text,
        ...(cited.length && { citations: cited }),
        ...(validAnnotation && { annotation: saved }),
        ...(pasted.length && { images: pasted }),
        // A send that was under way when CatKit closed may or may not have reached Eve.
        ...((sending === true || maybeSent === true) && { maybeSent: true }),
      },
    ];
  });
}

export function loadQueue(storage: Pick<Storage, "getItem">, key: string): MessageQueue {
  try {
    const raw = storage.getItem(key);
    if (!raw) return emptyQueue;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return settle({
      queued: readItems(parsed.queued),
      stash: readItems(parsed.stash),
      held: parsed.held === true,
    });
  } catch {
    return emptyQueue;
  }
}

export function saveQueue(
  storage: Pick<Storage, "setItem" | "removeItem">,
  key: string,
  queue: MessageQueue,
): void {
  try {
    if (!queue.queued.length && !queue.stash.length) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(queue));
  } catch {
    // A full or unavailable storage keeps the queue for this session only.
  }
}
