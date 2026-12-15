import { useEffect, useRef, useState } from "react";
import type { ConductorModelId } from "@shared/models.ts";
import { eveMessageBody, messageContext, visibleChatText } from "@shared/chat-message.ts";
import { messageRoles } from "@shared/agent-setup.ts";
import { packHeader } from "@shared/pack-notes.ts";
import { chatThreadHeader, freshChatSession } from "@shared/chat-memory.ts";
import { withoutCompactionSummary } from "@shared/compaction-summary.ts";
import type { EveAttachment } from "@shared/chat-message.ts";
import type { ChatEntry } from "@shared/pack.ts";
import type { PredictionTurn } from "@shared/composer-prediction.ts";
import {
  stepUsageFromEvent,
  type CallUsage,
  type StepUsage,
  type StreamMark,
} from "@shared/chat-threads.ts";
import { createStepClock } from "@shared/run-timing.ts";
import { inputToolMessages, pendingAfterEvent, type PendingInput } from "./eve-chat-input.ts";
import {
  chatFailure,
  type BlenderWait,
  type ChatFailure,
  type ModelRetry,
} from "./chat-failure.ts";
import { createFlushScheduler } from "./stream-flush.ts";
import { leftBehind, restartQuietMs } from "./restart-recovery.ts";

import { readStreamLine, streamMarkIndex, stringField } from "@shared/eve-stream.ts";
import {
  completeAssistantText,
  createStreamPosition,
  liveToolName,
  replayedEvent,
  repeatsToolInput,
  seenEvent,
  settleWorkingTools,
  trackCall,
  workingToolNames,
  updateCompactionMessages,
  updateAssistantText,
  updateToolMessages,
  type ChatMessage,
  type StreamEvent,
  generationCost,
} from "./eve-chat-state.ts";
export type { ChatPart, ChatMessage } from "./eve-chat-state.ts";
export type { PendingInput } from "./eve-chat-input.ts";
export type { EveAttachment } from "@shared/chat-message.ts";

let tokenPromise: Promise<string> | null = null;
const assistantQuietTimeoutMs = 5 * 60 * 1000;
const stopConfirmMs = 30_000;
// How long the stream reads before it lets the renderer draw a frame.
const streamSliceMs = 8;
async function authHeaders(packId: string, threadId?: string): Promise<Record<string, string>> {
  tokenPromise ??= window.catkit.eveToken();
  return {
    Authorization: `Bearer ${await tokenPromise}`,
    [packHeader]: packId,
    ...(threadId && { [chatThreadHeader]: threadId }),
  };
}

export function useEveChat(
  origin: string,
  packId: string,
  threadId: string,
  initialSessionId: string | null,
  initialChat: ChatEntry[],
  onSessionId: (id: string | null) => void,
  /**
   * The pack may have changed; `tool` names the tool whose result just arrived and
   * `turn` identifies the turn it ran in.
   */
  onChanged: (tool?: string, turn?: string) => void,
  onMessage: (entry: ChatEntry) => void,
  /**
   * The records below carry the event's place in its session's stream, so a replay of the
   * stream (every reopen of a conversation) is known to be recorded already.
   */
  onUsage: (usage: StepUsage, sessionId: string | null, mark?: StreamMark) => void,
  onImageCost: (
    callId: string,
    costUsd: number,
    kind: "image" | "model3d",
    credits?: number,
    mark?: StreamMark,
  ) => void,
  onCallUsage: (callId: string, usage: CallUsage, mark?: StreamMark) => void,
  recovery: {
    /** How long a run Eve's restart left behind may stay silent; tests shorten it. */
    quietMs?: number;
    /** The message with this `queuedId` reached Eve. */
    onReceived: (queuedId: string) => void;
    /** Eve's restart left the run behind, so it was cancelled and the session reset; `tools` got no result. */
    onInterrupted: (tools: string[]) => void;
  },
) {
  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    (initialSessionId ? [] : initialChat).map((entry) => ({
      id: entry.id,
      role: entry.role,
      parts: [{ type: "text", text: entry.text }],
      ...(entry.turnId && { turnId: entry.turnId }),
    })),
  );
  const [status, setStatus] = useState<"ready" | "streaming" | "resuming">(
    initialSessionId ? "resuming" : "ready",
  );
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [failure, setFailure] = useState<ChatFailure | null>(null);
  const [quietWarning, setQuietWarning] = useState<string | null>(null);
  // The model call waiting out a dropped connection, from the session status route.
  const [modelRetry, setModelRetry] = useState<ModelRetry | null>(null);
  // Set while this conversation's Blender job waits behind another conversation's.
  const [blenderWait, setBlenderWait] = useState<BlenderWait | null>(null);
  const blenderWaiting = useRef(false);
  blenderWaiting.current = blenderWait !== null;
  const [pending, setPending] = useState<PendingInput[]>([]);
  // The agent draws concept images with the model its latest received message chose.
  const [imageModel, setImageModel] = useState(() => messageRoles(undefined).images.model);
  const pendingRequests = useRef<PendingInput[]>([]);
  const sessionId = useRef<string | null>(initialSessionId);
  const settled = useRef(false);
  // The running turn, so its tools' scene changes share one undo step.
  const turnId = useRef<string | undefined>(undefined);
  // The CatKit turn the running agent turn belongs to: the one its first message
  // named. A steer later in the same agent turn joins it, whatever it names.
  const catkitTurn = useRef<{ bound: boolean; id?: string }>({ bound: false });
  // The latest agent turn to end since the last send, so the runner closes a CatKit
  // turn only when its own agent turn ends.
  const ended = useRef<AgentTurnEnd | null>(null);
  // When the stream was last opened; results from before it are replayed history.
  const streamOpenedAt = useRef(0);
  const abort = useRef<AbortController | null>(null);
  // Set while a send creates the turn's session, so a Stop clicked meanwhile can wait for it.
  const creating = useRef<Promise<void> | null>(null);
  const position = useRef(createStreamPosition(Boolean(initialSessionId)));
  const restoredEarlierChat = useRef(!initialSessionId);
  const lastActivityAt = useRef(Date.now());
  // Times each model run with its tools, and gathers the run's model and usage.
  const stepClock = useRef(createStepClock());
  const quietMs = recovery.quietMs ?? restartQuietMs;
  // The chat as the thread had it saved when this conversation opened. Its replay brings
  // those messages back, and each save is a locked write of the whole pack, so only a
  // message the thread doesn't have as it is, such as one that streamed while the
  // conversation was closed, is saved.
  const savedChat = useRef<Map<string, ChatEntry> | null>(null);
  function saveMessage(entry: ChatEntry): void {
    savedChat.current ??= new Map(initialChat.map((item) => [item.id, item]));
    const saved = savedChat.current.get(entry.id);
    if (
      saved &&
      saved.role === entry.role &&
      saved.text === entry.text &&
      saved.turnId === entry.turnId
    )
      return;
    handlers.current.onMessage(entry);
  }
  const handlers = useRef({
    onSessionId,
    onChanged,
    onMessage,
    onUsage,
    onImageCost,
    onCallUsage,
    ...recovery,
  });
  handlers.current = {
    onSessionId,
    onChanged,
    onMessage,
    onUsage,
    onImageCost,
    onCallUsage,
    ...recovery,
  };
  // Until a message is sent into it, this session may be one an Eve restart left behind
  // (see `leftBehind`). Its newest event's time, and when the stream last connected
  // after being down, are what that judges.
  const suspect = useRef(true);
  const newestEventAt = useRef(0);
  const connected = useRef(false);
  const connectedAt = useRef(0);
  // Turns seen to complete or fail, so a caller can tell a turn Eve ended
  // from a session that was reset under it.
  const turnEnds = useRef(0);
  // Stream events change the chat here first; React sees it when the batch flushes.
  const latestMessages = useRef(messages);
  // Results that only reload the pack, such as replayed ones: one reload per flush.
  const changedLater = useRef<{ turn: string | undefined } | null>(null);
  const flusher = useRef<ReturnType<typeof createFlushScheduler> | null>(null);
  flusher.current ??= createFlushScheduler(() => {
    setMessages(latestMessages.current);
    const later = changedLater.current;
    changedLater.current = null;
    if (later) handlers.current.onChanged(undefined, later.turn);
  });

  /** Change the chat; a stream event's change (`batched`) shows when its batch flushes. */
  function updateMessages(
    update: (current: ChatMessage[]) => ChatMessage[],
    batched = false,
  ): void {
    latestMessages.current = update(latestMessages.current);
    if (!batched) flusher.current!.flushNow();
  }

  function applyEvent(event: StreamEvent): void {
    if (seenEvent(position.current, event)) return;
    lastActivityAt.current = Date.now();
    const at = Date.parse(event.meta?.at ?? "");
    newestEventAt.current = Math.max(newestEventAt.current, Number.isFinite(at) ? at : Date.now());
    const data = event.data;
    const outcome = stringField(data, "outcome");
    if (event.type === "turn.settled" && (outcome === "completed" || outcome === "failed"))
      turnEnds.current += 1;
    setQuietWarning(null);
    setModelRetry(null);
    // A replayed event (the stream catching up, as when a conversation opens) reloads
    // the pack once, when its batch flushes; a live one reloads at once.
    const replayed = replayedEvent(event, streamOpenedAt.current);
    // A conversation restored mid-turn is only working once its turn's live events arrive.
    if (!replayed && turnId.current && !settled.current)
      setStatus((current) => (current === "resuming" ? "streaming" : current));
    const changed = (turn?: string) => {
      if (replayed) changedLater.current = { turn };
      else handlers.current.onChanged(undefined, turn);
    };
    // A status change shows with the chat as it is now.
    const showMessages = () => {
      if (replayed) setMessages(latestMessages.current);
      else flusher.current!.flushNow();
    };
    // Each event has its own mark, so a replay of the stream is known to be recorded.
    const place = event.meta?.position;
    const mark: StreamMark | undefined =
      sessionId.current && place
        ? { sessionId: sessionId.current, index: streamMarkIndex(place) }
        : undefined;
    // An event's ID in this session, for the chat entries it makes.
    const eventId =
      sessionId.current && place ? `${sessionId.current}:${place.line}.${place.index}` : undefined;
    const step = stepClock.current(event);
    if (step) {
      const usage = stepUsageFromEvent({
        turnId: step.turnId,
        stepIndex: step.stepIndex,
        usage: step.usage,
      });
      if (usage)
        handlers.current.onUsage(
          {
            ...usage,
            ...(step.modelId && { modelId: step.modelId }),
            timing: step.timing,
            ...(catkitTurn.current.id && { catkitTurnId: catkitTurn.current.id }),
          },
          sessionId.current,
          mark,
        );
    }
    if (event.type === "context.started" || event.type === "context.settled")
      updateMessages((current) => updateCompactionMessages(current, event), true);
    const call = event.type.startsWith("call.")
      ? trackCall(position.current.calls, event)
      : undefined;
    if (event.type === "call.settled") {
      const cost = generationCost(event, call);
      if (cost)
        handlers.current.onImageCost(cost.callId, cost.costUsd, cost.kind, cost.credits, mark);
      const usage = callUsageOf(data);
      if (usage) handlers.current.onCallUsage(usage.callId, usage.usage, mark);
    }
    if (event.type === "delivery.consumed") {
      const parts = Array.isArray(data?.parts) ? data.parts : [];
      const text = parts
        .flatMap((part) =>
          part?.kind === "text" && typeof part.text === "string" ? [part.text] : [],
        )
        .join("\n");
      const queuedId = text ? messageContext(text)?.queuedId : undefined;
      if (typeof queuedId === "string") handlers.current.onReceived(queuedId);
      if (text) {
        const context = messageContext(text);
        setImageModel(messageRoles(context).images.model);
        // The first message of an agent turn names its CatKit turn (Eve starts the turn
        // first), so the turn's usage and scene edits are that turn's. A later steer
        // joins the turn it arrived in, even one a held steer started after the reply.
        const named = typeof context?.catkitTurnId === "string" ? context.catkitTurnId : undefined;
        if (!catkitTurn.current.bound) {
          catkitTurn.current = { bound: true, ...(named && { id: named }) };
          if (named && named !== turnId.current) {
            turnId.current = named;
            changed(named);
          }
        }
        const turn = catkitTurn.current.id ?? named;
        const earlierChat =
          !restoredEarlierChat.current && event.meta?.at
            ? initialChat.filter((entry) => entry.createdAt < event.meta!.at!)
            : [];
        restoredEarlierChat.current = true;
        const entry: ChatEntry & { role: "user" } = {
          id: eventId ?? crypto.randomUUID(),
          role: "user",
          text: visibleChatText(text),
          createdAt: event.meta?.at ?? new Date().toISOString(),
          ...(turn && { turnId: turn }),
        };
        updateMessages(
          (current) =>
            current.some((message) => message.id === entry.id)
              ? current
              : [
                  ...earlierChat.map((entry): ChatMessage => ({
                    id: entry.id,
                    role: entry.role,
                    parts: [{ type: "text", text: entry.text }],
                    ...(entry.turnId && { turnId: entry.turnId }),
                  })),
                  ...current,
                  {
                    id: entry.id,
                    role: "user",
                    parts: [{ type: "text", text: entry.text }],
                    ...(entry.turnId && { turnId: entry.turnId }),
                  },
                ],
          true,
        );
        saveMessage(entry);
      }
    }
    // Answer text streams by part; reasoning and compaction summaries stay out of the chat.
    if (event.type === "content.delta") {
      const partId = stringField(data, "partId");
      const delta = stringField(data, "delta");
      if (!partId || !delta) return;
      // A part's first delta says what it is.
      if (data?.kind === "text" && !event.scope?.changeId) position.current.textParts.add(partId);
      if (!position.current.textParts.has(partId)) return;
      let id = position.current.drafts.get(partId);
      if (!id) position.current.drafts.set(partId, (id = crypto.randomUUID()));
      const draft = id;
      updateMessages((current) => updateAssistantText(current, draft, delta, true), true);
    }
    if (event.type === "content.completed" && data?.kind === "text") {
      const partId = stringField(data, "partId") ?? "";
      const id = position.current.drafts.get(partId) ?? null;
      position.current.drafts.delete(partId);
      position.current.textParts.delete(partId);
      const text = typeof data.value === "string" ? data.value : undefined;
      // Cut off by a stop or a steer, it stays as streamed and isn't saved as an answer.
      if (!text || data.interrupted === true || event.scope?.changeId) return;
      const entry = {
        id: eventId ?? id ?? crypto.randomUUID(),
        role: "assistant" as const,
        // The saved chat keeps the answer, not a compaction summary.
        text: withoutCompactionSummary(text).text,
        createdAt: event.meta?.at ?? new Date().toISOString(),
      };
      updateMessages((current) => completeAssistantText(current, id, entry.id, text), true);
      if (entry.text) saveMessage(entry);
    }
    if (
      event.type === "call.input" ||
      event.type === "call.requested" ||
      event.type === "call.progress" ||
      event.type === "call.settled"
    ) {
      if (!repeatsToolInput(position.current, event))
        updateMessages((current) => updateToolMessages(current, event, call), true);
      if (event.type === "call.settled") {
        const tool = liveToolName(event, streamOpenedAt.current, call);
        // A live tool names its scene change for the undo history; the rest only reload.
        if (tool) handlers.current.onChanged(tool, turnId.current);
        else changedLater.current = { turn: turnId.current };
      }
    }
    if (event.type === "turn.started") {
      showMessages();
      catkitTurn.current = { bound: false };
      turnId.current = crypto.randomUUID();
      // Known from the start, so a step the playground saves in this turn joins it.
      changed(turnId.current);
      settled.current = false;
      // Replaying a past turn while the session resumes isn't work; a live turn is.
      setStatus((current) => (replayed && current === "resuming" ? "resuming" : "streaming"));
      setConnectionError(null);
      setFailure(null);
    }
    const previousPending = pendingRequests.current;
    const nextPending = pendingAfterEvent(previousPending, event, position.current.calls);
    if (event.type === "interaction.opened" || event.type === "interaction.settled")
      updateMessages(
        (current) => inputToolMessages(current, previousPending, event, position.current.calls),
        true,
      );
    if (nextPending !== previousPending) {
      pendingRequests.current = nextPending;
      // An approval shows with the call it asks about.
      showMessages();
      setPending(nextPending);
    }
    const sessionFailed = event.type === "session.ended" && outcome === "failed";
    if (event.type === "turn.settled" || sessionFailed) {
      // A failed session ends its turn as cancelled first; the session's error is the turn's.
      const id = catkitTurn.current.id ?? (sessionFailed ? ended.current?.turnId : undefined);
      ended.current = {
        ...(id && { turnId: id }),
        outcome: sessionFailed ? "failed" : turnOutcome(outcome),
      };
      catkitTurn.current = { bound: false };
    }
    if ((event.type === "turn.settled" && outcome === "failed") || sessionFailed) {
      settled.current = true;
      setStatus("ready");
      const error = data?.error;
      setFailure(
        chatFailure(error && typeof error === "object" ? (error as Record<string, unknown>) : data),
      );
      updateMessages(settleWorkingTools, true);
      showMessages();
      changed();
      if (sessionFailed) resetSession();
    }
    // A turn that ends, or pauses for the user's answer, leaves the conversation ready.
    if ((event.type === "turn.settled" && outcome !== "failed") || event.type === "turn.paused") {
      settled.current = true;
      setStatus("ready");
      if (event.type === "turn.settled") {
        position.current.drafts.clear();
        position.current.textParts.clear();
        updateMessages((current) => settleWorkingTools(current, outcome === "completed"), true);
      }
      showMessages();
      changed();
    }
  }

  function resetSession(): void {
    suspect.current = false;
    newestEventAt.current = 0;
    ended.current = null;
    abort.current?.abort();
    abort.current = null;
    sessionId.current = null;
    position.current = createStreamPosition();
    stepClock.current = createStepClock();
    pendingRequests.current = [];
    setPending([]);
    updateMessages(settleWorkingTools);
    handlers.current.onSessionId(null);
  }

  function restoreSavedChat(): void {
    updateMessages((current) =>
      current.length
        ? current
        : initialChat.map((entry) => ({
            id: entry.id,
            role: entry.role,
            parts: [{ type: "text", text: entry.text }],
            ...(entry.turnId && { turnId: entry.turnId }),
          })),
    );
  }

  /** The session is gone, or older than this Eve can read: the saved chat stays. */
  function releaseSession(): void {
    resetSession();
    restoreSavedChat();
    setStatus("ready");
    setConnectionError(null);
  }

  async function readStream(id: string, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      // Eve ends a read after a while; reading again from the cursor picks up at once.
      let leaseEnded = false;
      try {
        streamOpenedAt.current = Date.now();
        const response = await fetch(
          `${origin}/eve/v1/session/${id}/stream?startIndex=${position.current.cursor}`,
          { signal, headers: await authHeaders(packId, threadId) },
        );
        if (signal.aborted) return void response.body?.cancel();
        // 409: the session is stranded, built by another Eve version, and can't run again.
        if (response.status === 404 || response.status === 409 || response.status === 410) {
          void response.body?.cancel();
          releaseSession();
          return;
        }
        if (!response.ok || !response.body) throw new Error("Could not open Eve's session stream.");
        setConnectionError(null);
        // Quiet while the stream was down doesn't count: events could not be heard.
        if (!connected.current) connectedAt.current = Date.now();
        connected.current = true;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        // The unfinished last line. Only the new chunk is scanned for newlines, so one
        // huge event line (a tool result) isn't rescanned on every chunk.
        let buffer = "";
        let catchingUp = false;
        let textOnly = true;
        /** Apply one line of the stream; false once the session can't be read on. */
        const readLine = (text: string): boolean => {
          const line = readStreamLine(
            JSON.parse(text),
            position.current.cursor,
            position.current.lastAt,
          );
          if (line.kind === "position") {
            position.current.cursor = Math.max(position.current.cursor, line.next);
            return true;
          }
          if (line.kind === "lease-ended") leaseEnded = true;
          if (line.kind === "ended" || line.kind === "outdated") {
            void reader.cancel();
            releaseSession();
            return false;
          }
          if (line.kind !== "events" && line.kind !== "invalid") return true;
          // Every stored line counts toward the cursor, events or not.
          position.current.awaitingReplay = false;
          position.current.cursor += 1;
          if (line.kind === "invalid") return true;
          if (line.at) position.current.lastAt = line.at;
          for (const event of line.events) {
            catchingUp = replayedEvent(event, streamOpenedAt.current);
            if (event.type !== "content.delta") textOnly = false;
            applyEvent(event);
            if (signal.aborted) return false;
          }
          return true;
        };
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const text = decoder.decode(value, { stream: true });
          const lastNewline = text.lastIndexOf("\n");
          if (lastNewline < 0) {
            buffer += text;
            continue;
          }
          const lines = (buffer + text.slice(0, lastNewline)).split("\n");
          buffer = text.slice(lastNewline + 1);
          catchingUp = false;
          textOnly = true;
          let sliceStart = performance.now();
          for (const line of lines) {
            if (signal.aborted) return;
            if (!line.trim()) continue;
            if (!readLine(line)) return;
            // A long batch lets the renderer draw, so the viewport never waits on the chat.
            if (performance.now() - sliceStart > streamSliceMs) {
              await new Promise((resolve) => setTimeout(resolve, 0));
              sliceStart = performance.now();
            }
          }
          if (!signal.aborted) flusher.current!.schedule(catchingUp, textOnly);
        }
        if (!signal.aborted && buffer.trim() && !readLine(buffer)) return;
        if (!signal.aborted) flusher.current!.flushNow();
      } catch (cause) {
        if (signal.aborted) return;
        connected.current = false;
        setConnectionError(cause instanceof Error ? cause.message : "Eve connection lost.");
      }
      if (!signal.aborted && !leaseEnded) await new Promise((resolve) => setTimeout(resolve, 700));
    }
  }

  useEffect(() => {
    if (!initialSessionId || abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    void readStream(initialSessionId, controller.signal);
    return () => {
      controller.abort();
      if (abort.current === controller) abort.current = null;
    };
  }, [initialSessionId, origin]);

  // A runner that unmounts stops its stream and never starts another.
  const alive = useRef(true);
  const stopTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      window.clearTimeout(stopTimer.current);
      flusher.current!.cancel();
      abort.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (status !== "streaming" && status !== "resuming") return;
    let checking = false;
    let disposed = false;
    // A run that ended reads "completed"; twice in a row, so a handoff or a stream
    // still catching up isn't mistaken for it.
    let completedReads = 0;
    const controller = new AbortController();
    const check = async () => {
      const id = sessionId.current;
      if (!id || checking) return;
      checking = true;
      try {
        const response = await fetch(
          `${origin}/catkit/v1/session/${encodeURIComponent(id)}/status`,
          {
            headers: await authHeaders(packId, threadId),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
          },
        );
        if (!response.ok) setBlenderWait(null);
        if (!response.ok || disposed || sessionId.current !== id)
          return void response.body?.cancel();
        const result = (await response.json()) as {
          status?: string;
          retry?: ModelRetry;
          startedAt?: number;
          blender?: BlenderWait & { running: boolean };
        };
        if (disposed || sessionId.current !== id) return;
        setModelRetry(result.retry ?? null);
        const wait =
          result.blender && !result.blender.running && result.blender.ahead > 0
            ? {
                ahead: result.blender.ahead,
                ...(result.blender.label && { label: result.blender.label }),
              }
            : null;
        // The same wait keeps its object, so the step lists that show it don't render again.
        setBlenderWait((current) =>
          current && wait && current.ahead === wait.ahead && current.label === wait.label
            ? current
            : wait,
        );
        completedReads = result.status === "completed" ? completedReads + 1 : 0;
        if (
          suspect.current &&
          leftBehind({
            status: result.status,
            eveStartedAt: result.startedAt,
            newestEventAt: newestEventAt.current,
            quietSince: Math.max(lastActivityAt.current, connectedAt.current),
            connected: connected.current,
            holding: pendingRequests.current.length > 0,
            now: Date.now(),
            quietMs,
          })
        ) {
          await interruptRestoredRun(id);
          return;
        }
        if (
          result.status !== "failed" &&
          result.status !== "missing" &&
          !(result.status === "completed" && completedReads >= 2)
        )
          return;
        resetSession();
        restoreSavedChat();
        setStatus("ready");
        setQuietWarning(null);
        setFailure(
          chatFailure({
            message:
              result.status === "missing"
                ? "The assistant no longer has this conversation's session. Your saved chat and pack work are intact. Send a message to start a fresh session."
                : result.status === "failed"
                  ? "The assistant session failed. Your saved pack work is intact. Send a message to start a fresh session."
                  : "The assistant session ended without reporting how this turn finished. Your saved chat and pack work are intact. Send a message to start a fresh session.",
          }),
        );
      } catch {
        // The event stream remains the primary source while the status route is unavailable.
        // Without a fresh answer the Blender wait is unknown, so the quiet warning isn't held off.
        if (!disposed) setBlenderWait(null);
      } finally {
        checking = false;
      }
    };
    // At least once per quiet period, so a run left behind is caught soon after it.
    const timer = window.setInterval(() => void check(), Math.min(10_000, quietMs));
    void check();
    return () => {
      disposed = true;
      controller.abort();
      window.clearInterval(timer);
      setModelRetry(null);
      setBlenderWait(null);
    };
  }, [origin, status]);

  useEffect(() => {
    if (status !== "streaming") return;
    const timer = window.setInterval(() => {
      // Waiting for another conversation's Blender job is not the assistant being quiet.
      if (blenderWaiting.current) lastActivityAt.current = Date.now();
      if (Date.now() - lastActivityAt.current < assistantQuietTimeoutMs) return;
      setQuietWarning(
        "The assistant has had no new activity for five minutes. Its current task may still be running.",
      );
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [status]);

  /**
   * Cancel a run Eve's restart left behind and release the conversation the way Stop's
   * release does: the saved chat stays and the next message starts a fresh session.
   * When Eve doesn't take the cancel, the run stays as it was and the next status
   * check judges it again.
   */
  async function interruptRestoredRun(id: string): Promise<void> {
    if (!alive.current) return;
    const tools = workingToolNames(latestMessages.current);
    const judged = newestEventAt.current;
    try {
      const response = await fetch(`${origin}/eve/v1/session/${id}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(await authHeaders(packId, threadId)) },
        body: "{}",
        signal: AbortSignal.timeout(5000),
      });
      void response.body?.cancel();
      if (!response.ok) return;
    } catch {
      return;
    }
    // Something happened while the cancel was in flight: the stream shows how it ends.
    if (
      !alive.current ||
      sessionId.current !== id ||
      !suspect.current ||
      newestEventAt.current !== judged
    )
      return;
    window.clearTimeout(stopTimer.current);
    resetSession();
    restoreSavedChat();
    setStatus("ready");
    setQuietWarning(null);
    setModelRetry(null);
    setFailure(chatFailure({ message: "Interrupted by restart." }));
    handlers.current.onInterrupted(tools);
  }

  /**
   * Send a message. With `steer`, it goes into the running turn: Eve interrupts
   * pending model generation, lets executing tools finish (a steer aborts the
   * `abortSignal` of the calls the turn waits on) and continues the same turn.
   * Once answer text has started, it waits for the next step; if the turn ends
   * there, the message starts the next turn.
   */
  async function send(
    text: string,
    model: ConductorModelId,
    attachments: EveAttachment[],
    clientContext: Record<string, unknown>,
    { steer = false, retry = true }: { steer?: boolean; retry?: boolean } = {},
  ): Promise<void> {
    if (!alive.current) throw new Error("This conversation has closed. Open it to send.");
    suspect.current = false;
    lastActivityAt.current = Date.now();
    setQuietWarning(null);
    if (freshChatSession(settled.current, steer)) {
      resetSession();
      restoredEarlierChat.current = true;
    }
    settled.current = false;
    const id = sessionId.current;
    if (steer && !id) throw new Error("There is no running turn to steer.");
    if (!steer) {
      ended.current = null;
      setStatus("streaming");
      setConnectionError(null);
      setFailure(null);
    }
    let created: () => void = () => {};
    const creation = id ? null : new Promise<void>((resolve) => (created = resolve));
    if (creation) creating.current = creation;
    try {
      const body = eveMessageBody(model, text, attachments, clientContext);
      const response = await fetch(
        id ? `${origin}/eve/v1/session/${id}` : `${origin}/eve/v1/session`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...(await authHeaders(packId, threadId)) },
          // Eve's channels steer by default. Ordinary sends queue explicitly, so one
          // that meets a turn CatKit hasn't seen start yet waits instead of steering it.
          body: JSON.stringify(id ? { ...body, turnPolicy: steer ? "steer" : "queue" } : body),
        },
      );
      if (!response.ok) {
        if (steer) throw new Error(await response.text());
        setStatus("ready");
        if (response.status === 409 && retry) {
          resetSession();
          return send(text, model, attachments, clientContext, { retry: false });
        }
        throw new Error(await response.text());
      }
      // An unread body keeps a 2 MB shared-memory buffer until the page reloads.
      if (id) void response.body?.cancel();
      if (!id) {
        const created = (await response.json()) as { sessionId?: string };
        if (!created.sessionId) throw new Error("Eve did not return a session.");
        sessionId.current = created.sessionId;
        position.current = createStreamPosition();
        stepClock.current = createStepClock();
        handlers.current.onSessionId(created.sessionId);
        // Closed while the session was created: the thread keeps it for whoever opens it.
        if (!alive.current) return;
        const controller = new AbortController();
        abort.current = controller;
        void readStream(created.sessionId, controller.signal);
      }
    } catch (cause) {
      // A failed steer leaves the running turn as it was.
      if (!steer) setStatus("ready");
      throw cause;
    } finally {
      created();
      if (creating.current === creation) creating.current = null;
    }
  }

  async function respond(requestId: string, optionId: string): Promise<void> {
    if (!sessionId.current) return;
    lastActivityAt.current = Date.now();
    setQuietWarning(null);
    const response = await fetch(`${origin}/eve/v1/session/${sessionId.current}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(await authHeaders(packId, threadId)) },
      body: JSON.stringify({ answers: [{ interactionId: requestId, optionId }] }),
    });
    if (!response.ok) throw new Error(await response.text());
    void response.body?.cancel();
    setStatus("streaming");
  }

  async function cancel(): Promise<void> {
    // Stop right after Send: the chat already shows the turn running while Eve creates
    // its session, so the cancel waits for the session rather than being lost.
    if (!sessionId.current && creating.current) await creating.current;
    const id = sessionId.current;
    if (!id) return;
    const response = await fetch(`${origin}/eve/v1/session/${id}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(await authHeaders(packId, threadId)) },
      body: "{}",
    });
    if (!response.ok) throw new Error(await response.text());
    void response.body?.cancel();
    // Eve confirms a stop by settling the turn cancelled. A run it no longer runs, such as
    // one a restart left behind, accepts the cancel and never confirms; release the
    // conversation so a new message starts a fresh session. Any event from the
    // session means it is alive and still stopping, so wait another period.
    window.clearTimeout(stopTimer.current);
    let quietSince = Date.now();
    const check = () => {
      if (!alive.current || sessionId.current !== id || settled.current) return;
      if (lastActivityAt.current > quietSince) {
        quietSince = Date.now();
        stopTimer.current = window.setTimeout(check, stopConfirmMs);
        return;
      }
      resetSession();
      restoreSavedChat();
      setStatus("ready");
      setQuietWarning(null);
      setFailure(
        chatFailure({
          message:
            "The assistant didn't confirm the stop, so its session was left behind, probably by a restart. Your saved chat and pack work are intact. Send a message to start a fresh session.",
        }),
      );
    };
    stopTimer.current = window.setTimeout(check, stopConfirmMs);
  }

  function retry(): void {
    const id = sessionId.current;
    if (!id || !alive.current) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setConnectionError(null);
    void readStream(id, controller.signal);
  }

  return {
    messages,
    status,
    error: failure?.message ?? connectionError ?? quietWarning,
    failure,
    connectionError,
    modelRetry,
    blenderWait,
    pending,
    imageModel,
    send,
    respond,
    cancel,
    retry,
    /** How many turns this session has seen complete or fail so far. */
    turnEnds: () => turnEnds.current,
    /** The latest agent turn to end since the last send, and the CatKit turn it was. */
    endedTurn: () => ended.current,
  };
}

/** How an agent turn ended, and the CatKit turn its first message named. */
export type AgentTurnEnd = {
  turnId?: string;
  outcome: "completed" | "cancelled" | "failed";
};

function turnOutcome(outcome: string | undefined): AgentTurnEnd["outcome"] {
  return outcome === "failed" || outcome === "cancelled" ? outcome : "completed";
}

/** Token usage a review or web research call reports in its result. */
function callUsageOf(data: Record<string, unknown> | undefined) {
  const output = data?.output as Record<string, unknown> | undefined;
  const review = (output?.readyReview ?? output?.blockoutReview) as
    | Record<string, unknown>
    | undefined;
  const usage = (review?.usage ?? output?.usage) as Partial<CallUsage> | undefined;
  const callId = data?.callId;
  if (typeof callId !== "string" || typeof usage?.modelId !== "string") return undefined;
  const count = (value: unknown) =>
    Number.isInteger(value) && (value as number) >= 0 ? (value as number) : 0;
  return {
    callId,
    usage: {
      modelId: usage.modelId,
      inputTokens: count(usage.inputTokens),
      outputTokens: count(usage.outputTokens),
      cacheReadTokens: count(usage.cacheReadTokens),
      cacheWriteTokens: count(usage.cacheWriteTokens),
      reasoningTokens: count(usage.reasoningTokens),
    },
  };
}

/** The builder's guess at the user's next message, or null when it has none. */
export async function predictNextMessage(
  origin: string,
  packId: string,
  threadId: string,
  model: ConductorModelId,
  turns: PredictionTurn[],
  signal: AbortSignal,
): Promise<string | null> {
  const response = await fetch(`${origin}/catkit/v1/composer-prediction`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders(packId, threadId)) },
    body: JSON.stringify({ model, turns }),
    signal,
  });
  if (!response.ok) throw new Error(await response.text());
  const { text } = (await response.json()) as { text?: unknown };
  return typeof text === "string" && text ? text : null;
}

/**
 * Ask Eve to name the thread with a cheap model; Eve saves it. Resolves to the saved
 * title, or null when the thread keeps its title.
 */
export async function requestThreadTitle(
  origin: string,
  packId: string,
  threadId: string,
  model: ConductorModelId,
  turns: PredictionTurn[],
  regenerate = false,
): Promise<string | null> {
  const response = await fetch(`${origin}/catkit/v1/thread-title`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await authHeaders(packId, threadId)) },
    body: JSON.stringify({ model, turns, regenerate }),
  });
  const reply = (await response.json().catch(() => ({}))) as { title?: unknown; error?: unknown };
  if (!response.ok)
    throw new Error(typeof reply.error === "string" ? reply.error : "Could not name the chat.");
  const { title } = reply;
  return typeof title === "string" && title ? title : null;
}
