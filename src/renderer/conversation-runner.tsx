import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { RunnerErrorBoundary } from "./view-error-boundary.tsx";
import { conversationOrigin } from "@shared/eve-origin.ts";
import { rolesContext } from "@shared/agent-setup.ts";
import { mentionedPacks, visibleChatText } from "@shared/chat-message.ts";
import { autoTitleAllowed, chatThreadContext, type ChatThread } from "@shared/chat-threads.ts";
import type { Pack } from "@shared/pack.ts";
import { predictionTranscript, type PredictionTurn } from "@shared/composer-prediction.ts";
import {
  automaticResumeDelayMs,
  continuationMessage,
  restartContinuationMessage,
  resumeMessage,
  unfinishedModels,
} from "@shared/chat-continuation.ts";
import type { TurnOutcome, TurnSummary } from "@shared/turn-changes.ts";
import { useAgentSetup } from "@/agent-setup-picker.tsx";
import type { ProviderStatus } from "@/settings-dialog.tsx";
import {
  predictNextMessage,
  requestThreadTitle,
  useEveChat,
  type EveAttachment,
} from "@/eve-chat.ts";
import type { ChatFailure } from "./chat-failure.ts";
import { withCitations } from "./citations.ts";
import { readPack } from "./pack-read.ts";
import { continuationsKey, mayContinue, recordContinuation } from "./restart-recovery.ts";
import {
  drainDecision,
  followUpAllowed,
  loadQueue,
  queueReducer,
  queueStorageKey,
  saveQueue,
  type QueuedMessage,
} from "./message-queue.ts";
import {
  conversationKey,
  conversations,
  runnerReport,
  type RunnerSnapshot,
} from "./conversations.ts";

/**
 * What a message says when sent: its citations, its text, or the annotation default.
 * Pasted images alone need no words; their links follow.
 */
export function messageText(item: QueuedMessage): string {
  return (
    withCitations(item.text, item.citations) ||
    (item.annotation ? "Make the changes marked in this view." : "")
  );
}

/** The waits before each new try of a save the pack lock turned away. */
export const busyRetryDelaysMs = [500, 1500, 4000];

/**
 * Run a save, trying again while the pack is busy: under load the main process's pack
 * lock times out, and a chat or spend save given up on stays missing for good.
 */
export async function retryWhenBusy<T>(
  write: () => Promise<T>,
  delays: readonly number[] = busyRetryDelaysMs,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await write();
    } catch (cause) {
      const busy = cause instanceof Error && cause.message.includes("Pack is busy");
      if (!busy || attempt >= delays.length) throw cause;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

type RunnerOptions = {
  eveReady: boolean;
  providers: ProviderStatus;
  /** How long a run Eve's restart left behind may stay silent; tests shorten it. */
  restartQuietMs?: number;
};

/** Every conversation that is visible or still working, kept running at the App level. */
/** A per-conversation switch kept in browser storage; off when storage is unavailable. */
function useStoredFlag(key: string) {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) === "true";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      if (value) localStorage.setItem(key, "true");
      else localStorage.removeItem(key);
    } catch {
      // The switch still works for this session.
    }
  }, [key, value]);
  return [value, setValue] as const;
}

export function ConversationRunners(options: RunnerOptions) {
  const live = useSyncExternalStore(conversations.subscribeLive, conversations.live);
  useEffect(() => void conversations.restore(), []);
  return live.map((snapshot) => {
    const key = conversationKey(snapshot.packId, snapshot.threadId);
    return (
      <RunnerErrorBoundary key={key} name={key}>
        <ThreadRunner snapshot={snapshot} {...options} />
      </RunnerErrorBoundary>
    );
  });
}

function ThreadRunner(props: RunnerOptions & { snapshot: RunnerSnapshot }) {
  const runner = useThreadRunner(props);
  const key = conversationKey(props.snapshot.packId, props.snapshot.threadId);
  useLayoutEffect(() => conversations.publish(key, runner, runnerReport(runner)));
  return null;
}

export type ThreadRunner = ReturnType<typeof useThreadRunner>;

/**
 * One conversation's live state: its Eve session, queue, automatic follow-up,
 * steering, approvals, spend recording and agent setup. The chat panel shows it and
 * calls it, so every action goes to the conversation it belongs to.
 */
/** How long a turn taken over after a restart waits for the replay to show its end. */
const resumedTurnGraceMs = 1500;

function useThreadRunner({
  snapshot,
  eveReady,
  providers,
  restartQuietMs,
}: RunnerOptions & { snapshot: RunnerSnapshot }) {
  const { packId, threadId } = snapshot;
  const [title, setTitle] = useState(snapshot.title);
  const [error, setError] = useState<string | null>(null);
  const setup = useAgentSetup(conversationKey(packId, threadId));
  const { model, reasoning } = setup.roles.builder;
  // Kept per conversation, so a reload or restart doesn't quietly start asking again.
  const [paidPreApproved, setPaidPreApproved] = useStoredFlag(
    `catkit.paidPreApproval.${packId}.${threadId}`,
  );
  // Composer choices that travel with every message, including automatic follow-ups.
  const composerContext = {
    paidGenerations: paidPreApproved ? "pre-approved" : "ask",
    ...(reasoning && { reasoning }),
    roles: rolesContext(setup.roles),
    // Said up front, so the agent asks for Blender before writing a script it can't run.
    ...(!providers.blender && {
      blender:
        "not found on this computer; ask the user to install it (blender.org) before building",
    }),
  };
  const changed = (tool?: string, turn?: string) => {
    conversations.noteTurn(packId, threadId, turn);
    conversations.packChanged(packId, tool, turn);
  };
  const showError = (message: string) => (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : message);
  // Usage is saved without reloading the whole pack: each save answers with its thread,
  // and the latest copy is kept here.
  const [usageThread, setUsageThread] = useState<ChatThread | null>(null);
  // Opening a conversation replays its usage, which the pack already has: a save that
  // left the thread as it was keeps it, rather than rendering the chat once per step.
  const rememberUsage = (next: ChatThread) => {
    setUsageThread((current) =>
      current && next?.updatedAt === current.updatedAt ? current : next,
    );
  };
  // Chat and spend saves run one after another, so one waiting out a busy pack keeps its place.
  const saves = useRef<Promise<unknown>>(Promise.resolve());
  function save<T>(write: () => Promise<T>, failed: string, saved?: (value: T) => void): void {
    saves.current = saves.current.then(() => retryWhenBusy(write)).then(saved, showError(failed));
  }
  const agent = useEveChat(
    conversationOrigin(window.catkit.eveRelayOrigins, threadId),
    packId,
    threadId,
    snapshot.sessionId,
    snapshot.chat,
    (id) => {
      void window.catkit
        .setThreadSession(packId, threadId, id)
        .then(() => changed())
        .catch(showError("Could not save this conversation."));
    },
    changed,
    (entry) =>
      save(
        () => window.catkit.appendThreadChat(packId, threadId, entry),
        "Could not save this message.",
      ),
    (usage, sessionId, mark) =>
      save(
        () => window.catkit.recordThreadUsage(packId, threadId, usage, sessionId, mark),
        "Could not save assistant usage.",
        rememberUsage,
      ),
    (callId, costUsd, kind, credits, mark) =>
      save(
        () =>
          window.catkit.recordThreadImageCost(
            packId,
            threadId,
            callId,
            costUsd,
            kind,
            credits,
            mark,
          ),
        "Could not save generation cost.",
        rememberUsage,
      ),
    (callId, usage, mark) =>
      save(
        () => window.catkit.recordThreadCallUsage(packId, threadId, callId, usage, mark),
        "Could not save review usage.",
        rememberUsage,
      ),
    {
      ...(restartQuietMs !== undefined && { quietMs: restartQuietMs }),
      onReceived: (queuedId) => dispatchQueue({ type: "received", id: queuedId }),
      onInterrupted: (tools) => continueAfterRestart.current(tools),
    },
  );

  // The turn this conversation runs, and whether it was stopped. Its record, saved in
  // the pack, keeps what the turn changed for the chat's Changes card and Undo; its
  // revisions carry its ID, which the automatic follow-up checks. The flag mirrors the
  // ref in state, so the runner counts as working until the turn is closed and the
  // follow-up checked. `resumed`: taken over after a restart.
  type OpenTurn = {
    id: string;
    stopped: boolean;
    sent: boolean;
    resumed?: boolean;
    /** A restart cut its run off, and CatKit is asking Eve to carry the turn on. */
    continuing?: boolean;
  };
  const turn = useRef<OpenTurn | null>(null);
  const [turnOpen, setTurnOpen] = useState(false);
  const openTurn = (next: OpenTurn | null) => {
    turn.current = next;
    setTurnOpen(next !== null);
  };
  /** Starts the turn's record; the turn goes ahead even if that fails. */
  async function beginTurn(automatic: boolean): Promise<string> {
    const id = crypto.randomUUID();
    await window.catkit
      .startTurn(packId, threadId, id, automatic)
      .catch((cause: unknown) => console.warn("[catkit] Could not record the turn:", cause));
    openTurn({ id, stopped: false, sent: false });
    return id;
  }
  /** Just before the message goes out: from now on the turn ends when the agent is ready. */
  const sendingTurn = (id: string | undefined) => {
    if (turn.current && turn.current.id === id) turn.current.sent = true;
  };
  // This conversation's finished turns, for their Changes cards.
  const [turns, setTurns] = useState<TurnSummary[]>([]);
  const refreshTurns = () =>
    window.catkit
      .listTurns(packId, threadId)
      .then(setTurns)
      .catch(() => {});
  // A turn left open is one CatKit closed in the middle of. With a session, it becomes
  // this runner's turn: completed if its own agent turn is seen ending, follow-up
  // included, and otherwise interrupted. Without one, it was cut off.
  useEffect(() => {
    void window.catkit
      .openTurn(packId, threadId)
      .then(async (open) => {
        if (!open || turn.current) return;
        if (snapshot.sessionId) {
          continued.current = Boolean(open.automatic);
          openTurn({ id: open.id, stopped: false, sent: true, resumed: true });
        } else await window.catkit.endTurn(packId, threadId, open.id, "interrupted");
      })
      .catch(() => {})
      .finally(refreshTurns);
  }, []);
  const continued = useRef(false);
  // Messages sent while the agent works wait here, per thread, across reloads.
  const queueKey = queueStorageKey(packId, threadId);
  const [queue, dispatchQueue] = useReducer(queueReducer, queueKey, (key) =>
    loadQueue(localStorage, key),
  );
  const queueNow = useRef(queue);
  queueNow.current = queue;
  useEffect(() => saveQueue(localStorage, queueKey, queue), [queueKey, queue]);
  const [editingQueued, setEditingQueued] = useState<string | null>(null);
  const [steering, setSteering] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // A failure the user chose to resume the queue past.
  const [resumedFailure, setResumedFailure] = useState<ChatFailure | null>(null);
  const [checkingFollowUp, setCheckingFollowUp] = useState(false);

  // Sends Eve accepted, with the turn ends counted before each. A queued message leaves
  // the queue when Eve reports receiving it. Without that report, a turn Eve ended after
  // the send handled it all the same; a session reset under it (a failure, a restart,
  // Stop's release) may not have, so it stays, held, as possibly sent.
  const delivered = useRef(new Map<string, number>());
  // The queued message the drain below last took, so an effect that runs twice sends it once.
  const drainedId = useRef<string | null>(null);
  useEffect(() => {
    if (agent.status !== "ready" || sending) return;
    for (const item of queue.queued) {
      const before = delivered.current.get(item.id);
      if (!item.sending || before === undefined) continue;
      delivered.current.delete(item.id);
      // Its send is over, so Resume can send it again once it is marked maybe sent.
      if (drainedId.current === item.id) drainedId.current = null;
      dispatchQueue({
        type: agent.turnEnds() > before ? "received" : "maybe-sent",
        id: item.id,
      });
    }
  }, [agent.status, sending, queue]);

  /** The pack and this thread as saved now, which every send describes. */
  async function freshThread(): Promise<{ fresh: Pack; thread: ChatThread }> {
    const fresh = await readPack(packId);
    const thread = fresh.threads?.find((item) => item.id === threadId);
    if (!thread) throw new Error("This conversation was removed.");
    if (thread.title !== title) setTitle(thread.title);
    return { fresh, thread };
  }

  useEffect(() => {
    const current = turn.current;
    if (agent.status !== "ready" || !current?.sent || agent.pending.length) return;
    const ended = agent.endedTurn();
    const own = ended?.turnId === current.id;
    // Another agent turn ended, such as one a steer started after this turn's reply
    // (the agent closes that one's record itself): this turn's own is still to come.
    if (ended?.turnId && !own && !current.stopped && !current.resumed) return;
    const finish = (outcome: TurnOutcome) => {
      openTurn(null);
      const closed = window.catkit.endTurn(packId, threadId, current.id, outcome);
      void closed.catch(() => {}).finally(refreshTurns);
      // A stopped turn is the user's decision, not a reason to continue. The user's
      // queued messages come before CatKit's automatic follow-up.
      if (outcome !== "completed" || agent.error || continued.current || !followUpAllowed(queue))
        return;
      setCheckingFollowUp(true);
      void closed
        .catch(() => false)
        .then(async () => {
          const { fresh, thread } = await freshThread();
          const unfinished = unfinishedModels(fresh, current.id);
          if (!unfinished.length || !followUpAllowed(queueNow.current)) return;
          continued.current = true;
          const turnId = await beginTurn(true);
          sendingTurn(turnId);
          await agent.send(continuationMessage(unfinished), model, [], {
            ...chatThreadContext(fresh, thread, []),
            ...composerContext,
            catkitTurnId: turnId,
          });
        })
        .catch(showError("Could not send the follow-up."))
        .finally(() => setCheckingFollowUp(false));
    };
    if (current.stopped) return finish("cancelled");
    if (ended && own) return finish(ended.outcome);
    if (!current.resumed) return finish(agent.failure ? "failed" : "completed");
    // Taken over after a restart, and its own agent turn not seen ending. The stream
    // may still be replaying the session, so it waits a moment for that.
    const timer = window.setTimeout(
      () => current.continuing || finish("interrupted"),
      resumedTurnGraceMs,
    );
    return () => window.clearTimeout(timer);
  }, [agent.status, turnOpen]);

  // A turn whose model connection dropped resumes once by itself, after a pause.
  // Each message the user sends allows one more; usage limits never resume.
  const resumeUsed = useRef(false);
  // Only a failure from a turn sent from this mount resumes: a remount replays the
  // session's last failure, which was already resumed or declined.
  const sentHere = useRef(false);
  const resumeTimer = useRef<number | undefined>(undefined);
  const [resumeAt, setResumeAt] = useState<number | null>(null);
  const resumeDue =
    agent.status === "ready" &&
    agent.failure?.kind === "connection" &&
    sentHere.current &&
    !resumeUsed.current;
  function cancelResume(): void {
    window.clearTimeout(resumeTimer.current);
    setResumeAt(null);
  }
  // Sends with the composer choices as they are when the pause ends.
  const resume = useRef(() => {});
  resume.current = () => {
    setResumeAt(null);
    // A queued message carries the conversation on instead, once this pause ends.
    if (!followUpAllowed(queueNow.current)) return;
    // A crash loop shares its cap with the restart continuation below.
    if (!mayContinue(localStorage, continuationsKey(packId, threadId))) return;
    recordContinuation(localStorage, continuationsKey(packId, threadId));
    // Counts as sending until Eve has the message, so a user send queues meanwhile.
    setSending(true);
    void freshThread()
      .then(async ({ fresh, thread }) => {
        const turnId = await beginTurn(true);
        sendingTurn(turnId);
        await agent.send(resumeMessage, model, [], {
          ...chatThreadContext(fresh, thread, []),
          ...composerContext,
          catkitTurnId: turnId,
        });
      })
      .catch(showError("Could not resume the conversation."))
      .finally(() => setSending(false));
  };
  useEffect(() => {
    if (!resumeDue) return;
    resumeUsed.current = true;
    // The queue doesn't hold for a failure CatKit resumes.
    setResumedFailure(agent.failure);
    setResumeAt(Date.now() + automaticResumeDelayMs);
    resumeTimer.current = window.setTimeout(() => resume.current(), automaticResumeDelayMs);
  }, [resumeDue]);
  useEffect(() => () => window.clearTimeout(resumeTimer.current), []);

  // A turn a restart cut off, which Eve didn't pick up again, continues once by itself:
  // at most three automatic continuations or resumes in five minutes, counted across
  // restarts, so a crash loop can't keep spending.
  const continueAfterRestart = useRef((_tools: string[]) => {});
  continueAfterRestart.current = (tools) => {
    const key = continuationsKey(packId, threadId);
    if (!mayContinue(localStorage, key)) {
      setError(
        "Interrupted by restart again and again, so CatKit isn't continuing on its own. Your saved chat and pack work are intact. Send a message to carry on.",
      );
      return;
    }
    recordContinuation(localStorage, key);
    // The continuation carries on the turn the restart cut off, so what it changes and
    // spends is that turn's. With no record open to carry on (its start failed, or it
    // began before turns were recorded), it gets a turn of its own, as a resume does.
    let cut = turn.current?.resumed ? turn.current : null;
    if (cut) cut.continuing = true;
    const close = (outcome: TurnOutcome) => {
      if (!cut || turn.current !== cut) return;
      openTurn(null);
      void window.catkit
        .endTurn(packId, threadId, cut.id, outcome)
        .catch(() => {})
        .finally(refreshTurns);
    };
    setSending(true);
    void (async () => {
      if (!cut) {
        await beginTurn(true);
        cut = turn.current;
        if (!cut) return;
      }
      const { thread, fresh } = await freshThread();
      // Stopped while it was being prepared: the user's decision, so nothing goes out.
      if (cut.stopped) return close("cancelled");
      // The cut-off turn began with the conversation's last user message.
      const since = thread.chat.findLast((entry) => entry.role === "user")?.createdAt;
      sentHere.current = true;
      sendingTurn(cut.id);
      await agent.send(restartContinuationMessage(tools, since), model, [], {
        ...chatThreadContext(fresh, thread, []),
        ...composerContext,
        catkitTurnId: cut.id,
      });
      // Eve has it: the turn now ends like any sent one, when the agent's turn ends or
      // its session resets.
      Object.assign(cut, { continuing: false, resumed: false });
    })()
      .catch((cause: unknown) => {
        close("interrupted");
        showError("Could not continue the conversation after the restart.")(cause);
      })
      .finally(() => setSending(false));
  };

  const busy = agent.status !== "ready" || sending;
  // A turn just ended and the follow-up check above is about to run: the same
  // condition, so a background runner isn't released before it can follow up.
  const followUpPending =
    turnOpen && agent.status === "ready" && !agent.pending.length && !agent.error;
  // Sending now would overlap the agent's work, so messages queue instead.
  const working = busy || checkingFollowUp || followUpPending || resumeDue || resumeAt !== null;
  const key = conversationKey(packId, threadId);
  const visible = useSyncExternalStore(
    conversations.subscribeStatus,
    () => conversations.visible === key,
  );

  // When a turn ends with nothing queued, the builder suggests the next message at
  // medium effort. It shows as the placeholder; Tab takes it.
  const [prediction, setPrediction] = useState<string | null>(null);
  const turnEnded = useRef(false);
  useEffect(() => {
    if (agent.status !== "ready") {
      if (agent.status === "streaming") turnEnded.current = true;
      setPrediction(null);
      return;
    }
    // Only the conversation in view suggests; a hidden one asks when it is shown.
    if (!turnEnded.current || working || agent.failure || queue.queued.length || !visible) return;
    turnEnded.current = false;
    const turns = predictionTranscript(agent.messages);
    if (turns.at(-1)?.role !== "assistant") return;
    const controller = new AbortController();
    let settled = false;
    predictNextMessage(
      conversationOrigin(window.catkit.eveRelayOrigins, threadId),
      packId,
      threadId,
      model,
      turns,
      controller.signal,
    )
      .then(setPrediction)
      // Without a suggestion the composer keeps its usual placeholder.
      .catch(() => {})
      .finally(() => (settled = true));
    return () => {
      if (settled) return;
      controller.abort();
      // The follow-up check briefly counts as working; ask again once it is done.
      turnEnded.current = true;
    };
  }, [agent.status, working, visible]);

  // A conversation still called "New chat" is named after the user's message, in the
  // background: the turn never waits for it, and a failure keeps the default title.
  const titling = useRef(false);
  function nameThread(turns: PredictionTurn[], regenerate = false): Promise<string | null> {
    if (titling.current)
      return regenerate
        ? Promise.reject(new Error("A title is already being written. Try again in a moment."))
        : Promise.resolve(null);
    titling.current = true;
    return requestThreadTitle(
      conversationOrigin(window.catkit.eveRelayOrigins, threadId),
      packId,
      threadId,
      model,
      turns,
      regenerate,
    )
      .then(async (named) => {
        if (named) {
          changed();
          // Show the saved title: a rename during the call wins over the reply.
          await freshThread().catch(() => undefined);
        }
        return named;
      })
      .finally(() => (titling.current = false));
  }

  /**
   * Send a message with the pack as it is now: tagged references, thread context
   * and composer choices are read at send time, so a queued message sees what the
   * previous turn left. With `steer`, it goes into the running turn. Resolves to the text
   * sent, as the chat will show it.
   */
  async function deliver(item: QueuedMessage, steer = false): Promise<string> {
    const { fresh, thread } = await freshThread();
    let text = messageText(item);
    const tagged = [...text.matchAll(/@\{([^}]+)\}/g)].map((match) => match[1]!);
    const scope = thread.scope;
    const scopedModel =
      scope.kind === "model" ? fresh.models.find((model) => model.id === scope.itemId) : undefined;
    const references = [
      ...fresh.references.filter((reference) =>
        tagged.some(
          (item) => item === reference.name || item === `pack reference: ${reference.name}`,
        ),
      ),
      ...(scopedModel?.references ?? []).filter((reference) =>
        tagged.some(
          (item) => item === reference.name || item === `model reference: ${reference.name}`,
        ),
      ),
    ];
    const attachments: EveAttachment[] = [];
    for (const reference of references) {
      const data = await window.catkit.readAsset(packId, reference.path);
      attachments.push({
        type: "file",
        data,
        mediaType: data.slice(5, data.indexOf(";")),
        filename: reference.name,
      });
    }
    // Only packs this message names are shared, and the agent may only read them.
    const mentioned = text.includes("@{pack:")
      ? mentionedPacks(text, await window.catkit.listPacks(), packId)
      : [];
    let context: Record<string, unknown> = {
      ...chatThreadContext(fresh, thread, tagged),
      ...composerContext,
      // Eve's delivery.consumed echoes it, which takes the message off the queue.
      queuedId: item.id,
      ...(mentioned.length && {
        mentionedPacks: mentioned.map((item) => ({ ...item, access: "read-only" })),
      }),
    };
    if (item.annotation) {
      attachments.push({
        type: "file",
        data: await window.catkit.readAsset(packId, item.annotation.path),
        mediaType: "image/png",
        filename: "annotated-view.png",
      });
      text += `\n\n[Annotated view](${item.annotation.path})`;
      context = { ...context, annotation: item.annotation.context };
    }
    for (const [index, path] of (item.images ?? []).entries()) {
      const data = await window.catkit.readAsset(packId, path);
      attachments.push({
        type: "file",
        data,
        mediaType: data.slice(5, data.indexOf(";")),
        filename: path.slice(path.lastIndexOf("/") + 1),
      });
      text += `${text ? "\n\n" : ""}[Pasted image ${index + 1}](${path})`;
    }
    if (item.images?.length) context = { ...context, pastedImages: item.images };
    // A steer joins the running turn, which keeps its own follow-up bookkeeping.
    if (!steer) {
      continued.current = false;
      resumeUsed.current = false;
      sentHere.current = true;
      cancelResume();
    }
    const turnId = steer ? turn.current?.id : await beginTurn(false);
    if (turnId) context = { ...context, catkitTurnId: turnId };
    const turns = [
      ...predictionTranscript(agent.messages),
      { role: "user" as const, text: visibleChatText(messageText(item)) },
    ];
    const turnEnds = agent.turnEnds();
    if (!steer) sendingTurn(turnId);
    try {
      await agent.send(text, model, attachments, context, { steer });
      if (queueNow.current.queued.some((queued) => queued.id === item.id))
        delivered.current.set(item.id, turnEnds);
    } catch (cause) {
      // A message that never started a turn has nothing to follow up.
      if (!steer) {
        openTurn(null);
        void window.catkit
          .endTurn(packId, threadId, turnId!, "failed")
          .catch(() => {})
          .finally(refreshTurns);
      }
      throw cause;
    }
    if (autoTitleAllowed(thread))
      void nameThread(turns).catch((cause: unknown) =>
        console.warn("[catkit] Could not title the conversation:", cause),
      );
    return text;
  }

  const canSteer =
    agent.status === "streaming" &&
    !agent.pending.length &&
    eveReady &&
    !agent.connectionError &&
    !sending &&
    steering === null;

  // Steered messages Eve accepted but the agent hasn't taken yet: once answer text
  // has started, Eve holds them until the next step, which can take a while.
  // `sent` is the whole text, pasted images' links included, which the chat's echo starts
  // with; `text` alone is empty for a message of only images.
  const [steered, setSteered] = useState<
    Array<{ id: string; text: string; sent: string; after: number }>
  >([]);
  useEffect(() => {
    if (!steered.length) return;
    const taken = (entry: (typeof steered)[number]) =>
      agent.messages
        .slice(entry.after)
        .some(
          (message) =>
            message.role === "user" &&
            message.parts.some((part) => part.type === "text" && part.text.startsWith(entry.sent)),
        );
    if (steered.some(taken)) setSteered((current) => current.filter((entry) => !taken(entry)));
  }, [agent.messages, steered]);
  // A turn that ends hands any held steer to the next turn, which shows it.
  useEffect(() => {
    if (agent.status === "ready") setSteered([]);
  }, [agent.status]);

  /** Send a queued message into the running turn; it goes back to the queue if that fails. */
  async function steer(item: QueuedMessage): Promise<void> {
    setSteering(item.id);
    setError(null);
    dispatchQueue({ type: "sending", id: item.id });
    const after = agent.messages.length;
    try {
      const sent = await deliver(item, true);
      setSteered((current) => [...current, { id: item.id, text: messageText(item), sent, after }]);
    } catch (cause) {
      dispatchQueue({ type: "restore", item, hold: false });
      delivered.current.delete(item.id);
      const detail = cause instanceof Error ? ` ${cause.message}` : "";
      setError(`Could not steer, so the message is queued.${detail}`);
    } finally {
      setSteering(null);
    }
  }

  /** Send now; the caller has checked the agent isn't working. */
  async function sendNow(item: QueuedMessage): Promise<void> {
    setSending(true);
    setError(null);
    try {
      await deliver(item);
    } finally {
      setSending(false);
    }
  }

  // Send the next queued message when a turn ends: one per turn, in order.
  const failedTurn = agent.failure !== null && agent.failure !== resumedFailure;
  const drain = drainDecision(queue, {
    status: agent.status,
    pendingInputs: agent.pending.length,
    failed: failedTurn,
    busy: sending || checkingFollowUp || steering !== null || resumeAt !== null,
    offline: !eveReady || Boolean(agent.connectionError),
    editingId: editingQueued,
  });
  const drainItem = drain.kind === "send" ? drain.item : null;
  // Each queued message is taken once, even when an effect runs twice.
  useEffect(() => {
    if (!drainItem || drainedId.current === drainItem.id) return;
    drainedId.current = drainItem.id;
    dispatchQueue({ type: "sending", id: drainItem.id });
    setSending(true);
    setError(null);
    void deliver(drainItem)
      .catch((cause: unknown) => {
        drainedId.current = null;
        delivered.current.delete(drainItem.id);
        dispatchQueue({ type: "restore", item: drainItem, hold: true });
        setError(cause instanceof Error ? cause.message : "Could not send the queued message.");
      })
      .finally(() => setSending(false));
  }, [drainItem]);

  /**
   * Undo one of this conversation's turns, or redo it. Its scene changes become one
   * step of the scene's own undo history, so Ctrl Z there doesn't contradict it.
   */
  async function restoreTurn(turnId: string, direction: "undo" | "redo") {
    if (working) throw new Error("This conversation is working. Wait for its turn to end.");
    try {
      const result = await window.catkit.restoreTurn(packId, threadId, turnId, direction);
      if (result.applied.length)
        conversations.packChanged(
          packId,
          `${direction}_turn`,
          `${direction}:${turnId}:${Date.now()}`,
        );
      return result;
    } finally {
      await refreshTurns();
    }
  }

  /** Stop this conversation's turn; its queue holds until Resume. */
  function stop(): void {
    // A stopped turn is the user's decision, not a reason to continue.
    if (turn.current) turn.current.stopped = true;
    cancelResume();
    dispatchQueue({ type: "hold" });
    void agent.cancel().catch(showError("Could not stop the assistant."));
  }

  return {
    packId,
    threadId,
    title,
    agent,
    setup,
    model,
    reasoning,
    paidPreApproved,
    setPaidPreApproved,
    error,
    setError,
    usageThread,
    /** The thread's spend as this runner last saved it, else as it started. */
    spend: usageThread?.spend ?? snapshot.spend,
    queue,
    dispatchQueue,
    drain,
    editingQueued,
    setEditingQueued,
    steering,
    steered,
    canSteer,
    busy,
    working,
    /** A paused turn is asking the user something; a new session would drop the question. */
    awaitingAnswer: agent.pending.length > 0,
    failed: failedTurn,
    /** When CatKit resumes a turn its model connection dropped; null when it won't. */
    resumeAt,
    /** Leave the dropped turn failed: the queue holds until Resume. */
    cancelResume() {
      cancelResume();
      setResumedFailure(null);
    },
    prediction,
    /** The conversation was renamed in the chat header. */
    renamed: setTitle,
    /** Name the conversation again from what it says now, replacing any title. */
    regenerateTitle: () => nameThread(predictionTranscript(agent.messages), true),
    resumeQueue() {
      setResumedFailure(agent.failure);
      dispatchQueue({ type: "resume" });
    },
    sendNow,
    steer,
    stop,
    /** This conversation's finished turns, oldest first, for their Changes cards. */
    turns,
    restoreTurn,
    respond: (requestId: string, optionId: string) =>
      void agent.respond(requestId, optionId).catch(showError("Could not send your answer.")),
  };
}
