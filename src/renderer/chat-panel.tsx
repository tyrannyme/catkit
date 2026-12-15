import {
  createContext,
  Fragment,
  useCallback,
  memo,
  useContext,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type Key,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  Archive,
  ArrowUp,
  AtSign,
  BadgeCheck,
  Box,
  CircleDollarSign,
  CornerUpRight,
  Repeat2,
  Folder,
  History,
  Images,
  FileText,
  Layers3,
  ListPlus,
  LoaderCircle,
  MessageSquareQuote,
  Paperclip,
  MoreHorizontal,
  Pencil,
  PenLine,
  Plus,
  Quote,
  Sparkles,
  Square,
  X,
} from "@/icons.tsx";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuTrigger,
} from "@/components/ui/menu.tsx";
import { renameConversationEvent, runnerIsIdle } from "./conversation-commands.ts";
import { launchSend } from "./send-burst.ts";
import { connected } from "./model-menu.tsx";
import { conductorProvider, providerId } from "@shared/models.ts";
import { recommendedReasoning } from "@shared/reasoning.ts";
import { EffortPicker } from "@/effort-picker.tsx";
import { AgentSetupPicker, conversationRoles } from "@/agent-setup-picker.tsx";
import { blenderDownload, type ProviderStatus } from "@/settings-dialog.tsx";
import { connectionLogos } from "@/provider-logos.tsx";
import { UsagePopover } from "@/usage-popover.tsx";
import type { Pack, PackModel, PackSummary, PlaygroundScene } from "@shared/pack.ts";
import { PackThumbnail } from "@/pack-thumbnail.tsx";
import { annotationContext, type AnnotationDraft } from "@shared/annotations.ts";
import {
  activeChatThread,
  byRecentActivity,
  threadCost,
  type ChatThread,
} from "@shared/chat-threads.ts";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatPart } from "@/eve-chat.ts";
import {
  automaticResumePrefix,
  automaticRestartPrefix,
  isAutomaticMessage,
} from "@shared/chat-continuation.ts";
import { assetUrl } from "./asset-url.ts";
import { UserMessageText } from "./user-message-text.tsx";
import { ModelThumbnail } from "@/model-thumbnail.tsx";
import markIcon from "@/assets/mark.svg";
import {
  followUpModels,
  groupChatActivity,
  turnCardPlacement,
  type ChatBlock,
} from "./chat-activity.ts";
import { TurnChangesCard } from "./turn-changes-card.tsx";
import { useStagedStart } from "./staged-mount.ts";
import { chatFailure, modelRetryLabel } from "./chat-failure.ts";
import { BlenderWaitContext, ToolActivity } from "./tool-activity.tsx";
import { CaptureLightbox, useCaptureAsset, type CaptureItem } from "./capture-preview.tsx";
import { splitArtifactLinks } from "./capture-links.ts";
import { chatUrl, splitMarkdownBlocks } from "./markdown-blocks.ts";
import { ChatModelPreview } from "./chat-model-preview.tsx";
import { ChatApprovalCard } from "./chat-approval-card.tsx";
import { renderAnnotatedImage } from "./annotation-drawing.ts";
import { DropMenu, DropMenuHeading, DropMenuItem } from "./drop-menu.tsx";
import { waitLabel, type QueuedMessage } from "./message-queue.ts";
import type { ThreadRunner } from "./conversation-runner.tsx";
import {
  conversationKey,
  useConversationStatuses,
  useVisibleConversation,
  type ConversationDetail,
} from "./conversations.ts";
import { ConversationBadge, ConversationDetailLine } from "./conversation-status.tsx";
import { MessageQueuePanel, isQueueDrag } from "./message-queue-panel.tsx";
import {
  citationSubject,
  citationSummary,
  modelTag,
  packCitation,
  quoteCitation,
  type Citation,
} from "./citations.ts";
import {
  CitePopover,
  SelectionCiteButton,
  quotableSelection,
  type QuotableSelection,
} from "./cite-popover.tsx";
import { draftSaveDelayMs, draftStorageKey, loadDraft, saveDraft } from "./composer-draft.ts";
import {
  caretAtEdge,
  historyEntries,
  stepHistory,
  type HistoryPosition,
} from "./composer-history.ts";
import {
  activeMentionId,
  detectMentionTrigger,
  filterMentions,
  replaceMention,
  stepMention,
} from "./composer-mention.ts";
import "./chat-panel.css";
import "./chat-threads.css";

const steerShortcut = navigator.userAgent.includes("Mac") ? "⌘Enter" : "Ctrl+Enter";
const stashShortcut = navigator.userAgent.includes("Mac") ? "⌘S" : "Ctrl+S";

type ChatPanelProps = {
  pack: Pack;
  selectedModel: PackModel | undefined;
  selectedScene: PlaygroundScene;
  eveReady: boolean;
  onChanged(): void | Promise<void>;
  onFiles(files: FileList): void;
  providers: ProviderStatus;
  /** Attached to the next message when it has marks. */
  annotation: AnnotationDraft | null;
  onAnnotationSent(): void;
  /**
   * Model tags or capture links to add to the composer, from a tray's "Mention in
   * chat"; `key` repeats a request.
   */
  /** Opens Settings ▸ Connections, the way out of a connection failure. */
  onOpenSettings(): void;
  mention?: { text: string[]; key: number } | null;
  /** A citation to attach to the composer, from a tray's "Cite in chat"; added once per id. */
  citation?: Citation | null;
};

export function ChatPanel(props: ChatPanelProps) {
  const thread = activeChatThread(props.pack);
  return <ThreadChatPanel key={thread.id} {...props} thread={thread} />;
}

function ThreadChatPanel(props: ChatPanelProps & { thread: ChatThread }) {
  const runner = useVisibleConversation<ThreadRunner>(props.pack.id, props.thread.id);
  // The conversation arrives through a store, which React renders in one go; mounting
  // it is deferred instead, even when it is already running, so React splits that
  // render between the viewport's frames. Once mounted, its updates render at once.
  const mounted = useDeferredValue(runner !== null, false);
  if (!runner || !mounted)
    return (
      <aside className="chat-panel" data-panel-region="chat" tabIndex={-1}>
        <div className="chat-thinking">
          <LoaderCircle size={14} className="spin" /> Opening conversation…
        </div>
      </aside>
    );
  return (
    <BlenderWaitContext.Provider value={runner.agent.blenderWait}>
      <ConversationView {...props} runner={runner} />
    </BlenderWaitContext.Provider>
  );
}

function ConversationView({
  pack,
  selectedModel,
  selectedScene,
  eveReady,
  onChanged,
  onFiles,
  providers,
  annotation,
  onAnnotationSent,
  onOpenSettings,
  mention,
  citation,
  thread,
  runner,
}: ChatPanelProps & { thread: ChatThread; runner: ThreadRunner }) {
  // What was being typed here comes back after looking at another conversation, and
  // after a restart.
  const draftKey = draftStorageKey(pack.id, thread.id);
  const [initialDraft] = useState(() => loadDraft(localStorage, draftKey));
  const [input, setInput] = useState(initialDraft.input);
  const [citations, setCitations] = useState<Citation[]>(initialDraft.citations);
  const draft = useRef({ input, citations });
  draft.current = { input, citations };
  useEffect(() => {
    const timer = setTimeout(
      () => saveDraft(localStorage, draftKey, draft.current),
      draftSaveDelayMs,
    );
    return () => clearTimeout(timer);
  }, [draftKey, input, citations]);
  useEffect(() => () => saveDraft(localStorage, draftKey, draft.current), [draftKey]);
  const {
    agent,
    setup,
    model,
    reasoning,
    paidPreApproved,
    setPaidPreApproved,
    error,
    setError,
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
    awaitingAnswer,
    prediction,
    resumeAt,
  } = runner;
  // Countdowns for a model call retrying its connection and a turn about to resume.
  const now = useNow(Boolean(agent.modelRetry?.retryAt) || resumeAt !== null);
  const [dropKind, setDropKind] = useState<"files" | "mention" | null>(null);
  const dragDepth = useRef(0);
  const [connectionTimedOut, setConnectionTimedOut] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [threadTitle, setThreadTitle] = useState(thread.title);
  const [threadBusy, setThreadBusy] = useState(false);
  const [regeneratingTitle, setRegeneratingTitle] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const sendSlot = useRef<HTMLSpanElement>(null);
  const statuses = useConversationStatuses();
  // Ctrl K's Rename conversation opens the same field as the menu.
  useEffect(() => {
    const rename = () => {
      setThreadTitle(thread.title);
      setEditingTitle(true);
    };
    window.addEventListener(renameConversationEvent, rename);
    return () => window.removeEventListener(renameConversationEvent, rename);
  }, [thread.title]);

  /** Thread changes (new, switch, rename, archive) never wait for a running turn. */
  async function mutateThread(operation: () => Promise<unknown>): Promise<void> {
    if (threadBusy) return;
    setThreadBusy(true);
    setError(null);
    try {
      await operation();
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the thread.");
    } finally {
      setThreadBusy(false);
    }
  }

  const focusedItemId = "itemId" in thread.scope ? thread.scope.itemId : null;
  const focusedModel =
    thread.scope.kind === "model"
      ? pack.models.find((model) => model.id === focusedItemId)
      : undefined;
  const focusedScene =
    thread.scope.kind === "scene"
      ? pack.scenes.find((scene) => scene.id === focusedItemId)
      : undefined;
  const scopeName = focusedModel?.name ?? focusedScene?.name ?? pack.name;
  const activeThreads = byRecentActivity(
    (pack.threads ?? [thread]).filter((item) => !item.archivedAt),
  );
  const archivedThreads = byRecentActivity((pack.threads ?? []).filter((item) => item.archivedAt));
  const usageThread = runner.usageThread;
  const usage = usageThread && usageThread.updatedAt >= thread.updatedAt ? usageThread : thread;
  const threadState = (id: string) =>
    statuses.find((item) => item.packId === pack.id && item.threadId === id);

  // Follow new output while the reader is at the bottom. Only the reader's own
  // scrolling stops it: content that grows or shifts later (thumbnails, previews,
  // review images) must not leave them behind.
  const followOutput = useRef(true);
  const lastUserScroll = useRef(0);
  const scrollContent = useRef<HTMLDivElement>(null);
  // The observer alone follows the bottom: reading `scrollHeight` after every stream
  // flush makes the browser lay out the whole transcript each time.
  useEffect(() => {
    const element = scroller.current;
    const content = scrollContent.current;
    if (!element || !content) return;
    const observer = new ResizeObserver(() => {
      if (followOutput.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(content);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const markUserScroll = () => {
    lastUserScroll.current = Date.now();
  };

  useEffect(() => {
    if (eveReady) {
      setConnectionTimedOut(false);
      return;
    }
    const timeout = setTimeout(() => setConnectionTimedOut(true), 5000);
    return () => clearTimeout(timeout);
  }, [eveReady]);

  /** Adds each text to the end of the composer, then puts the caret after them. */
  function insertText(...texts: string[]): void {
    let next = input;
    for (const text of texts) next = `${next}${next && !next.endsWith(" ") ? " " : ""}${text} `;
    setComposerText(next, next.length);
  }

  // Typing `@` names a pack item: the word under the caret filters the menu.
  const [caret, setCaret] = useState(input.length);
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const [highlight, setHighlight] = useState<{ id: string | null; query: string }>({
    id: null,
    query: "",
  });
  const trigger = useMemo(() => detectMentionTrigger(input, caret), [input, caret]);
  const tagOpen = trigger !== null && trigger.rangeStart !== closedAt;
  const mentionMenu = useRef<HTMLDivElement>(null);
  const mentionButton = useRef<HTMLButtonElement>(null);
  const [pendingCaret, setPendingCaret] = useState<number | null>(null);
  // A mention picked or a prompt recalled puts the caret where the text now ends.
  useLayoutEffect(() => {
    if (pendingCaret === null) return;
    composerInput.current?.setSelectionRange(pendingCaret, pendingCaret);
    setCaret(pendingCaret);
    setPendingCaret(null);
  }, [pendingCaret, input]);
  const setComposerText = (text: string, at: number) => {
    setInput(text);
    setPendingCaret(at);
  };
  const startWith = (text: string) => {
    setComposerText(text, text.length);
    composerInput.current?.focus();
  };

  // Other packs are listed when the menu opens; a mention lets the agent read one.
  const [otherPacks, setOtherPacks] = useState<PackSummary[]>([]);
  useEffect(() => {
    if (!tagOpen) return;
    let live = true;
    void window.catkit.listPacks().then(
      (packs) => {
        if (live) setOtherPacks(packs.filter((item) => item.id !== pack.id));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [tagOpen, pack.id]);

  const mentionItems = useMemo<MentionItem[]>(() => {
    const tag = (
      id: string,
      kind: string,
      name: string,
      text: string,
      thumbnail: MentionThumbnail,
    ) => ({ id, label: name, detail: kind, kind, tag: text, thumbnail }) satisfies MentionItem;
    return [
      tag(`pack:${pack.id}`, "Pack", pack.name, modelTag(pack.name), {
        type: "pack",
        path: pack.captures.at(-1),
      }),
      ...otherPacks.map((item): MentionItem => ({
        id: `other:${item.id}`,
        label: item.name,
        detail: "Other pack",
        kind: "Other pack",
        other: item,
        thumbnail: { type: "other-pack", pack: item },
      })),
      ...pack.models.map((item) =>
        tag(`model:${item.id}`, "Model", item.name, modelTag(item.name), {
          type: "model",
          model: item,
        }),
      ),
      ...pack.references.map((item) =>
        tag(
          `reference:${item.id}`,
          "Pack reference",
          item.name,
          modelTag(`pack reference: ${item.name}`),
          { type: "image", path: item.path },
        ),
      ),
      ...(pack.documents ?? []).map((item) =>
        tag(`document:${item.id}`, "Document", item.name, modelTag(`pack document: ${item.name}`), {
          type: "document",
        }),
      ),
      ...(focusedModel?.references ?? []).map((item) =>
        tag(
          `model-reference:${item.id}`,
          "Model reference",
          item.name,
          modelTag(`model reference: ${item.name}`),
          { type: "image", path: item.path },
        ),
      ),
      ...pack.scenes.map((item) =>
        tag(`scene:${item.id}`, "Scene", item.name, modelTag(item.name), { type: "scene" }),
      ),
    ];
  }, [pack, otherPacks, focusedModel]);
  const query = trigger?.query ?? "";
  const matches = useMemo(() => filterMentions(mentionItems, query), [mentionItems, query]);
  const activeId = activeMentionId({
    ids: matches.map((item) => item.id),
    highlighted: highlight.id,
    query,
    highlightedQuery: highlight.query,
  });
  useEffect(() => {
    if (tagOpen && activeId)
      mentionMenu.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [tagOpen, activeId]);

  /** Replaces the typed `@word` with the item's tag, or adds a pack's chip, and keeps typing. */
  function pickMention(item: MentionItem): void {
    if (!trigger) return;
    if (item.other) {
      const other = item.other;
      if (!citations.some((entry) => entry.kind === "pack" && entry.packId === other.id))
        setCitations((current) => [
          ...current,
          packCitation(crypto.randomUUID(), other.id, other.name),
        ]);
    }
    const next = replaceMention(input, trigger, item.tag ?? "");
    setComposerText(next.text, next.caret);
    composerInput.current?.focus();
  }
  useEffect(() => {
    if (!trigger) setClosedAt(null);
  }, [trigger]);
  const closeMention = () => {
    if (trigger) setClosedAt(trigger.rangeStart);
  };
  const toggleMention = () => {
    const field = composerInput.current;
    if (!field) return;
    if (tagOpen) {
      closeMention();
      field.focus();
      return;
    }
    if (trigger) {
      setClosedAt(null);
      field.focus();
      return;
    }
    // The button types an `@` at the caret, so the menu filters and closes like a typed one.
    const at = field.selectionStart ?? input.length;
    const lead = at > 0 && !/\s/.test(input[at - 1]!) ? " " : "";
    setClosedAt(null);
    setComposerText(
      `${input.slice(0, at)}${lead}@${input.slice(field.selectionEnd ?? at)}`,
      at + lead.length + 1,
    );
    field.focus();
  };
  // A press outside the menu, the composer and its button closes the menu.
  useEffect(() => {
    if (!tagOpen) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        mentionMenu.current?.contains(target) ||
        composerInput.current?.contains(target) ||
        mentionButton.current?.contains(target)
      )
        return;
      closeMention();
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [tagOpen, trigger?.rangeStart]);

  // ArrowUp and ArrowDown recall what was sent here; a recalled prompt stays recalled
  // until it is edited.
  const historyPosition = useRef<HistoryPosition | null>(null);
  function recall(direction: "back" | "forward"): boolean {
    const field = composerInput.current;
    if (!field) return false;
    if (!caretAtEdge(input, field.selectionStart, field.selectionEnd, direction)) return false;
    const step = stepHistory({
      direction,
      entries: historyEntries(agent.messages),
      position: historyPosition.current,
      current: input,
    });
    if (!step) return false;
    historyPosition.current = step.position;
    // Back leaves the caret at the start so ArrowUp keeps going; forward at the end.
    setComposerText(step.text, direction === "back" ? 0 : step.text.length);
    return true;
  }

  function composerKey(event: KeyboardEvent<HTMLTextAreaElement>): void {
    // A key that picks a candidate in an input method is not the user's own.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const modifier = event.ctrlKey || event.metaKey;
    if (tagOpen && !modifier && !event.shiftKey && !event.altKey) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMention();
        return;
      }
      const item = matches.find((entry) => entry.id === activeId);
      if (item && (event.key === "Enter" || event.key === "Tab")) {
        event.preventDefault();
        if (!event.repeat) pickMention(item);
        return;
      }
      if (item && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        setHighlight({
          id: stepMention(
            matches.map((entry) => entry.id),
            activeId,
            event.key === "ArrowDown" ? "down" : "up",
          ),
          query,
        });
        return;
      }
    }
    if (event.key === "Tab" && !event.shiftKey && !modifier && !input && prediction) {
      event.preventDefault();
      setComposerText(prediction, prediction.length);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) void send(modifier ? "steer" : "send");
    } else if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !modifier &&
      !event.shiftKey &&
      !event.altKey
    ) {
      if (recall(event.key === "ArrowUp" ? "back" : "forward")) event.preventDefault();
    } else if (modifier && !event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void send("stash");
    }
  }

  // Each mention applies once; a thread opened later doesn't repeat the last one.
  const appliedMention = useRef(mention?.key);
  useEffect(() => {
    if (!mention || appliedMention.current === mention.key) return;
    appliedMention.current = mention.key;
    insertText(...mention.text);
    composerInput.current?.focus();
  }, [mention]);

  function addCitation(next: Citation): void {
    setCitations((current) => [...current, next]);
    composerInput.current?.focus();
  }
  const appliedCitation = useRef(citation?.id);
  useEffect(() => {
    if (!citation || appliedCitation.current === citation.id) return;
    appliedCitation.current = citation.id;
    addCitation(citation);
  }, [citation]);

  // Selecting words in a reply offers a Cite button, which opens the comment popover.
  const [selectionCite, setSelectionCite] = useState<QuotableSelection | null>(null);
  const [quoteDraft, setQuoteDraft] = useState<QuotableSelection | null>(null);
  // After the event, so a click inside a selection has collapsed it first.
  const offerQuote = () => setTimeout(() => setSelectionCite(quotableSelection(true)));

  const marked = annotation?.marks.length ? annotation : null;
  // Pasted images wait here as data URLs and are saved to the pack when the message goes.
  const [pasted, setPasted] = useState<Array<{ id: string; dataUrl: string }>>([]);
  const [viewingPasted, setViewingPasted] = useState<number | null>(null);
  const pastedTrigger = useRef<HTMLButtonElement | null>(null);
  const provider = providerId(model);
  const modelConnected = provider === "codex" ? providers.codex : connected(provider, providers);
  const [needsSetup, setNeedsSetup] = useState(false);
  const hasDraft = Boolean(input.trim() || marked || citations.length || pasted.length);

  function onComposerPaste(event: ClipboardEvent<HTMLTextAreaElement>): void {
    const files = Array.from(event.clipboardData.files).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (!files.length) return;
    event.preventDefault();
    for (const file of files) {
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
        setError("Paste a PNG, JPEG or WebP image.");
        continue;
      }
      if (file.size > 15 * 1024 * 1024) {
        setError("Pasted images must be under 15 MB.");
        continue;
      }
      const reader = new FileReader();
      reader.onload = () =>
        setPasted((current) => [
          ...current,
          { id: crypto.randomUUID(), dataUrl: String(reader.result) },
        ]);
      reader.readAsDataURL(file);
    }
  }

  /** Save the marked view to the pack now, so it can wait in the queue. */
  async function saveMarkedView(draft: AnnotationDraft): Promise<QueuedMessage["annotation"]> {
    const image = await renderAnnotatedImage(draft.image, draft.marks);
    const path = await window.catkit.saveAnnotation(pack.id, image);
    await onChanged();
    return {
      path,
      marks: draft.marks.length,
      context: annotationContext(path, draft.view, draft.marks),
    };
  }

  /**
   * Enter sends, or queues while the agent works. Ctrl/⌘+Enter steers the
   * running turn instead, and Ctrl/⌘+S sets the message aside in the stash.
   */
  async function send(mode: "send" | "steer" | "stash" = "send"): Promise<void> {
    const value = input.trim();
    const cited = citations;
    const images = pasted;
    if (!hasDraft) return;
    const target =
      mode === "stash"
        ? "stash"
        : mode === "steer" && canSteer
          ? "steer"
          : working || awaitingAnswer
            ? "queue"
            : "send";
    if (target === "send" && !eveReady) return;
    if (target === "send" && !modelConnected) {
      setNeedsSetup(true);
      return;
    }
    setNeedsSetup(false);
    setError(null);
    setComposerText("", 0);
    setCitations([]);
    setPasted([]);
    followOutput.current = true;
    try {
      const saved = marked ? await saveMarkedView(marked) : undefined;
      const imagePaths: string[] = [];
      for (const image of images) {
        const comma = image.dataUrl.indexOf(",");
        imagePaths.push(
          await window.catkit.saveChatImage(
            pack.id,
            image.dataUrl.slice(comma + 1),
            image.dataUrl.slice(5, image.dataUrl.indexOf(";")),
          ),
        );
      }
      if (imagePaths.length) await onChanged();
      const item: QueuedMessage = {
        id: crypto.randomUUID(),
        text: value,
        ...(cited.length && { citations: cited }),
        ...(saved && { annotation: saved }),
        ...(imagePaths.length && { images: imagePaths }),
      };
      if (target === "send") await runner.sendNow(item);
      if (marked) onAnnotationSent();
      if (target === "queue" || target === "stash")
        dispatchQueue({ type: "add", item, to: target === "stash" ? "stash" : "queued" });
      if (target === "steer") await runner.steer(item);
    } catch (cause) {
      setComposerText(value, value.length);
      setCitations(cited);
      setPasted(images);
      setError(cause instanceof Error ? cause.message : "Could not send message.");
    }
  }

  const queueStatus = drain.kind === "wait" ? waitLabel(drain.reason) : null;

  function onDrop(event: DragEvent<HTMLDivElement>): void {
    if (isQueueDrag(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDropKind(null);
    const taggedNames = event.dataTransfer.getData("text/x-catkit-tags");
    const taggedName = event.dataTransfer.getData("text/x-catkit-tag");
    if (taggedNames) insertText(...(JSON.parse(taggedNames) as string[]).map(modelTag));
    else if (taggedName) insertText(modelTag(taggedName));
    else if (event.dataTransfer.files.length) onFiles(event.dataTransfer.files);
  }

  const pending = agent.pending;
  const failure = error ? chatFailure({ message: error }) : agent.failure;
  const showSetup = (needsSetup && !modelConnected) || failure?.kind === "setup";
  const usageLimit = failure?.kind === "usage-limit";
  const chatBlocks = useMemo(() => groupChatActivity(agent.messages), [agent.messages]);
  // The transcript shows the pack's assets, so a save that touched only a conversation's
  // usage, as every agent step does, leaves it alone.
  const transcriptPack = useMemo(
    () => pack,
    [pack.id, pack.models, pack.references, pack.captures, pack.annotations, pack.chatImages],
  );
  // Each finished turn's Changes card, after the turn's last block.
  const turns = runner.turns;
  const cards = useMemo(
    () => turnCardPlacement(chatBlocks, new Set(turns.map((record) => record.id))),
    [chatBlocks, turns],
  );
  const turnUsage = usage.usageByTurn;
  const turnById = useMemo(() => new Map(turns.map((record) => [record.id, record])), [turns]);
  // The runner is a new object on every stream flush; the cards keep one restore.
  const restoreTurnNow = useRef(runner.restoreTurn);
  restoreTurnNow.current = runner.restoreTurn;
  const restoreTurn = useCallback(
    (turnId: string, direction: "undo" | "redo") => restoreTurnNow.current(turnId, direction),
    [],
  );
  const cardAfter = useCallback(
    (blockId: string) => {
      const turnId = cards.get(blockId);
      const record = turnId === undefined ? undefined : turnById.get(turnId);
      if (!record) return null;
      return (
        <TurnChangesCard
          summary={record}
          pack={transcriptPack}
          usage={turnUsage}
          working={working}
          restore={restoreTurn}
        />
      );
    },
    [cards, turnById, transcriptPack, turnUsage, working, restoreTurn],
  );
  const hasActiveTool = chatBlocks.some(
    (block) =>
      block.type === "activity" &&
      block.tools.some((tool) => tool.state === "preparing" || tool.state === "working"),
  );

  return (
    <aside className="chat-panel" data-panel-region="chat" tabIndex={-1}>
      <div className="chat-header">
        <div className="chat-thread-heading">
          <Select
            value={thread.id}
            disabled={threadBusy}
            onValueChange={(value) =>
              void mutateThread(() => window.catkit.setActiveThread(pack.id, value))
            }
          >
            <SelectTrigger
              className="chat-thread-select"
              aria-label="Conversation"
              title={thread.title}
            >
              <SelectValue />
              <ConversationBadge
                status={statuses.filter(
                  (item) => item.packId === pack.id && item.threadId !== thread.id,
                )}
                summary
              />
            </SelectTrigger>
            <SelectContent>
              {activeThreads.map((item) => (
                <SelectItem
                  key={item.id}
                  value={item.id}
                  detail={
                    <ThreadDetail
                      packId={pack.id}
                      thread={item}
                      live={
                        // The open one as its composer and usage ring show it.
                        item.id === thread.id
                          ? { model, reasoning, cost: threadCost(usage.spend) }
                          : threadState(item.id)?.detail
                      }
                    />
                  }
                >
                  <span className="chat-thread-option">
                    <span>{item.title}</span>
                    <ConversationBadge status={threadState(item.id)} />
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span>
            {thread.scope.kind === "pack"
              ? "Pack"
              : thread.scope.kind === "model"
                ? "Model"
                : "Scene"}{" "}
            · {scopeName}
            {!eveReady && (
              <span className="connection">
                {" "}
                · <span className="connection-dot" />
                {connectionTimedOut ? "Agent unavailable" : "Connecting…"}
              </span>
            )}
          </span>
        </div>
        <div className="chat-thread-actions">
          <UsagePopover thread={usage} />
          <DropMenu label="New" icon={<Plus size={15} aria-hidden="true" />} className="chat-new">
            {(close) => (
              <>
                <DropMenuHeading>New conversation about</DropMenuHeading>
                <DropMenuItem
                  icon={<Folder size={15} />}
                  disabled={threadBusy}
                  onSelect={() => {
                    close();
                    void mutateThread(() =>
                      window.catkit.createThread(
                        pack.id,
                        { kind: "pack" },
                        "",
                        runnerIsIdle(runner),
                      ),
                    );
                  }}
                >
                  Whole pack
                </DropMenuItem>
                {selectedModel && (
                  <DropMenuItem
                    icon={<Box size={15} />}
                    disabled={threadBusy}
                    onSelect={() => {
                      close();
                      void mutateThread(() =>
                        window.catkit.createThread(
                          pack.id,
                          { kind: "model", itemId: selectedModel.id },
                          "",
                          runnerIsIdle(runner),
                        ),
                      );
                    }}
                  >
                    Model · {selectedModel.name}
                  </DropMenuItem>
                )}
                <DropMenuItem
                  icon={<Layers3 size={15} />}
                  disabled={threadBusy}
                  onSelect={() => {
                    close();
                    void mutateThread(() =>
                      window.catkit.createThread(
                        pack.id,
                        { kind: "scene", itemId: selectedScene.id },
                        "",
                        runnerIsIdle(runner),
                      ),
                    );
                  }}
                >
                  Scene · {selectedScene.name}
                </DropMenuItem>
              </>
            )}
          </DropMenu>
          <Menu>
            <MenuTrigger
              className="chat-header-icon"
              aria-label="Archived conversations"
              title="Archived conversations"
              disabled={!archivedThreads.length}
            >
              <History size={16} />
            </MenuTrigger>
            <MenuContent align="end">
              <MenuGroup>
                <MenuLabel>Restore archived</MenuLabel>
                {archivedThreads.map((item) => (
                  <MenuItem
                    key={item.id}
                    disabled={threadBusy}
                    onClick={() =>
                      void mutateThread(() =>
                        window.catkit.updateThread(pack.id, item.id, { archived: false }),
                      )
                    }
                  >
                    {item.title}
                  </MenuItem>
                ))}
              </MenuGroup>
            </MenuContent>
          </Menu>
          <Menu>
            <MenuTrigger
              className="chat-header-icon"
              aria-label="Conversation actions"
              title="Conversation actions"
            >
              <MoreHorizontal size={16} />
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem
                icon={<Pencil size={16} />}
                disabled={threadBusy}
                onClick={() => {
                  setThreadTitle(thread.title);
                  setEditingTitle(true);
                }}
              >
                Rename conversation…
              </MenuItem>
              <MenuItem
                icon={<Sparkles size={16} />}
                disabled={threadBusy || regeneratingTitle || !agent.messages.length}
                onClick={() => {
                  // Only this item waits for the model; the other thread controls stay usable.
                  setRegeneratingTitle(true);
                  setError(null);
                  runner
                    .regenerateTitle()
                    .then((named) => {
                      if (!named) setError("No title came back. Try again.");
                    })
                    .catch((cause: unknown) =>
                      setError(
                        cause instanceof Error ? cause.message : "Could not regenerate the title.",
                      ),
                    )
                    .finally(() => setRegeneratingTitle(false));
                }}
              >
                Regenerate title
              </MenuItem>
              <MenuItem
                icon={<Archive size={16} />}
                disabled={busy || threadBusy || activeThreads.length < 2}
                title={
                  activeThreads.length < 2
                    ? "Keep at least one conversation"
                    : busy
                      ? "Stop or finish this conversation before archiving it"
                      : undefined
                }
                onClick={() =>
                  void mutateThread(() =>
                    window.catkit.updateThread(pack.id, thread.id, { archived: true }),
                  )
                }
              >
                Archive conversation
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </div>
      {editingTitle && (
        <form
          className="chat-thread-rename"
          onSubmit={(event) => {
            event.preventDefault();
            void mutateThread(() =>
              window.catkit.updateThread(pack.id, thread.id, { title: threadTitle }),
            ).then(() => {
              runner.renamed(threadTitle.trim().slice(0, 120) || thread.title);
              setEditingTitle(false);
            });
          }}
        >
          <input
            aria-label="Conversation name"
            value={threadTitle}
            maxLength={120}
            onChange={(event) => setThreadTitle(event.target.value)}
            autoFocus
          />
          <button type="submit" disabled={threadBusy || !threadTitle.trim()}>
            Save
          </button>
        </form>
      )}
      <div
        className="chat-scroll"
        ref={scroller}
        onWheel={markUserScroll}
        onTouchMove={markUserScroll}
        onPointerDown={markUserScroll}
        onKeyDown={markUserScroll}
        onMouseUp={offerQuote}
        onKeyUp={offerQuote}
        onScroll={(event) => {
          const element = event.currentTarget;
          if (element.scrollHeight - element.scrollTop - element.clientHeight < 48)
            followOutput.current = true;
          else if (Date.now() - lastUserScroll.current < 1000) followOutput.current = false;
        }}
      >
        <div ref={scrollContent}>
          {agent.messages.length === 0 ? (
            <div className="chat-intro">
              <div className="chat-intro-mark">
                <img src={markIcon} alt="" />
              </div>
              {pack.models.length ? (
                <>
                  <h3>{scopeName}</h3>
                  <p>
                    Ask for a model, a scene change or a capture. Drag models and references in to
                    mention them, or use <strong>Annotate</strong> on the view to mark what to
                    change.
                  </p>
                </>
              ) : (
                <>
                  <h3>What are we making?</h3>
                  <p>
                    Describe the shapes, colours and materials you want. The agent can save these as
                    style notes for the whole pack.
                  </p>
                </>
              )}
              {!providers.blender && <BlenderNotice />}
              {agent.messages.length === 0 && (pack.threads?.length ?? 1) <= 1 && (
                <div className="chat-intro-actions">
                  {/* Each suggestion fills the composer; nothing sends on its own. */}
                  <button onClick={() => startWith("Help me define the style for this pack.")}>
                    <PenLine size={16} /> Describe the visual direction
                  </button>
                  <button
                    onClick={() =>
                      startWith(
                        "I'll attach concept art. Match its style and write it down as the pack's style notes.",
                      )
                    }
                  >
                    <Images size={16} /> Add concept art and match it
                  </button>
                  {pack.models.length ? (
                    <button onClick={() => startWith("What should we make next for this pack?")}>
                      <Box size={16} /> Suggest the next model
                    </button>
                  ) : (
                    <button onClick={() => startWith("What should we make first for this pack?")}>
                      <Box size={16} /> Suggest a first model
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : null}
          <ChatTranscript blocks={chatBlocks} pack={transcriptPack} cardAfter={cardAfter} />
          {pending.map((request) => (
            <ChatApprovalCard
              key={request.requestId}
              request={request}
              pack={pack}
              imageModel={agent.imageModel}
              respond={(optionId) => runner.respond(request.requestId, optionId)}
            />
          ))}
          {steered.map((entry) => (
            <div className="chat-message user chat-message-steering" key={entry.id}>
              <div className="chat-message-content">
                <div className="chat-text">{entry.text}</div>
                <span className="chat-steering-note">
                  <CornerUpRight size={12} aria-hidden="true" /> Steering · the agent reads this at
                  its next step
                </span>
              </div>
            </div>
          ))}
          {agent.status === "streaming" && agent.modelRetry ? (
            <div className="chat-thinking" role="status">
              <LoaderCircle size={14} className="spin" /> {modelRetryLabel(agent.modelRetry, now)}
            </div>
          ) : agent.status === "streaming" && !hasActiveTool && pending.length === 0 ? (
            <div className="chat-thinking">
              <LoaderCircle size={14} className="spin" /> Working…
            </div>
          ) : null}
          {resumeAt !== null && !error ? (
            <div className="chat-thinking chat-resume" role="status">
              <LoaderCircle size={14} className="spin" />
              <span>
                The connection to the model dropped. CatKit resumes the turn in{" "}
                {Math.max(1, Math.ceil((resumeAt - now) / 1000))} s.
              </span>
              <button type="button" onClick={runner.cancelResume}>
                Don't resume
              </button>
            </div>
          ) : (
            (showSetup || error || agent.error) && (
              <div className="chat-error" role="alert">
                {showSetup ? (
                  <>
                    <strong>Connect a model to chat.</strong>
                    <p className="chat-error-guidance">
                      Choose “Your own model server” for a local model, or connect a provider.
                    </p>
                    <div className="chat-error-actions">
                      <button type="button" className="secondary-button" onClick={onOpenSettings}>
                        Connection settings
                      </button>
                    </div>
                  </>
                ) : usageLimit ? (
                  <>
                    <strong>Codex usage limit reached</strong>
                    <p>{failure.message}</p>
                    <p className="chat-error-guidance">
                      Wait until your limit resets, then send another message.
                      {(providers.anthropic || providers.opencodeGo) &&
                        " You can also switch to another provider’s model below."}
                    </p>
                  </>
                ) : failure?.kind === "blender" ? (
                  <>
                    <strong>Blender isn't responding.</strong>
                    <p>{failure.message}</p>
                    <p className="chat-error-guidance">
                      Blender may be busy with another job, closed, or still starting. Send the
                      request again once it answers, or check it in Connection settings.
                    </p>
                    <div className="chat-error-actions">
                      <button type="button" className="secondary-button" onClick={onOpenSettings}>
                        Connection settings
                      </button>
                    </div>
                  </>
                ) : (
                  (error ?? agent.error)
                )}
                {!error && !agent.failure && agent.connectionError && (
                  <button type="button" onClick={agent.retry}>
                    Retry connection
                  </button>
                )}
              </div>
            )
          )}
        </div>
      </div>
      {selectionCite && !quoteDraft && (
        <SelectionCiteButton
          point={selectionCite.point}
          scroller={scroller.current}
          onCite={() => {
            setQuoteDraft(selectionCite);
            setSelectionCite(null);
          }}
          onDismiss={() => setSelectionCite(null)}
        />
      )}
      {quoteDraft && (
        <CitePopover
          point={quoteDraft.point}
          label="Cite the selected text"
          onSave={(comment) => {
            setQuoteDraft(null);
            window.getSelection()?.removeAllRanges();
            addCitation(quoteCitation(crypto.randomUUID(), quoteDraft.text, comment));
          }}
          onCancel={() => setQuoteDraft(null)}
        />
      )}
      <div
        className="chat-composer-wrap"
        onDragOver={(event) => event.preventDefault()}
        onDragEnter={(event) => {
          if (isQueueDrag(event)) return;
          event.preventDefault();
          dragDepth.current += 1;
          setDropKind(Array.from(event.dataTransfer.types).includes("Files") ? "files" : "mention");
        }}
        onDragLeave={(event) => {
          if (isQueueDrag(event)) return;
          event.preventDefault();
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDropKind(null);
        }}
        onDrop={onDrop}
      >
        {dropKind && (
          <div className="chat-drop-overlay">
            {dropKind === "files" ? "Add files to pack" : "Mention item in chat"}
          </div>
        )}
        {tagOpen && (
          <div className="tag-menu" role="listbox" aria-label="Mention in chat" ref={mentionMenu}>
            {matches.length === 0 && <p className="tag-menu-empty">Nothing named “{query}”</p>}
            {matches.map((item) => (
              <button
                type="button"
                role="option"
                key={item.id}
                aria-selected={item.id === activeId}
                title={
                  item.other
                    ? `Let the agent read and copy from ${item.label} in this thread`
                    : undefined
                }
                // Keeps focus, and the caret, in the composer.
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => item.id !== activeId && setHighlight({ id: item.id, query })}
                onClick={() => pickMention(item)}
              >
                <MentionThumbnail packId={pack.id} thumbnail={item.thumbnail} />
                <span>
                  {item.kind} · {item.label}
                </span>
              </button>
            ))}
          </div>
        )}
        <MessageQueuePanel
          queue={queue}
          dispatch={dispatchQueue}
          status={queueStatus}
          canResume={
            drain.kind === "wait" &&
            (drain.reason === "held" || drain.reason === "maybe-sent" || drain.reason === "failed")
          }
          onResume={runner.resumeQueue}
          canSteer={canSteer}
          steeringId={steering}
          onSteer={(item) => {
            followOutput.current = true;
            void runner.steer(item);
          }}
          steerShortcut={steerShortcut}
          editingId={editingQueued}
          onEditingChange={setEditingQueued}
        />
        <form
          className="chat-composer"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            // A clicked Send launches; Enter stays still, like other keyboard actions.
            if (hasDraft && modelConnected && eveReady && !working && !awaitingAnswer)
              launchSend(sendSlot.current);
            void send();
          }}
        >
          {marked && (
            <div className="chat-annotation-chip">
              <PenLine size={13} />
              Annotated view · {marked.marks.length} {marked.marks.length === 1 ? "mark" : "marks"}{" "}
              attached
            </div>
          )}
          {citations.length > 0 && (
            <ul className="chat-citations" aria-label="Citations">
              {citations.map((item) => (
                <li
                  className="chat-citation-chip"
                  key={item.id}
                  title={
                    item.kind === "pack"
                      ? `${item.name}: the agent can read this pack and copy from it, but not change it`
                      : citationSummary(item)
                  }
                >
                  {item.kind === "pack" ? (
                    <PackThumbnail
                      packId={item.packId}
                      className="chat-citation-pack"
                      iconSize={12}
                    />
                  ) : item.kind === "quote" ? (
                    <Quote size={12} aria-hidden="true" />
                  ) : (
                    <MessageSquareQuote size={13} aria-hidden="true" />
                  )}
                  <strong>{citationSubject(item)}</strong>
                  {item.kind === "pack" && !item.comment && (
                    <span className="chat-citation-comment">read only</span>
                  )}
                  {item.comment && <span className="chat-citation-comment">{item.comment}</span>}
                  <button
                    type="button"
                    aria-label={`Remove citation: ${citationSummary(item)}`}
                    title="Remove"
                    onClick={() => {
                      setCitations((current) => current.filter((entry) => entry.id !== item.id));
                      composerInput.current?.focus();
                    }}
                  >
                    <X size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {pasted.length > 0 && (
            <ul className="chat-pasted-images" aria-label="Pasted images">
              {pasted.map((image, index) => (
                <li key={image.id}>
                  <button
                    type="button"
                    className="chat-pasted-view"
                    aria-label={`View pasted image ${index + 1}`}
                    onClick={(event) => {
                      pastedTrigger.current = event.currentTarget;
                      setViewingPasted(index);
                    }}
                  >
                    <img src={image.dataUrl} alt="" />
                  </button>
                  <button
                    type="button"
                    className="chat-pasted-remove"
                    aria-label={`Remove pasted image ${index + 1}`}
                    title="Remove"
                    onClick={() => {
                      setPasted((current) => current.filter((entry) => entry.id !== image.id));
                      composerInput.current?.focus();
                    }}
                  >
                    <X size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {viewingPasted !== null && pasted.length > 0 && (
            <CaptureLightbox
              packId={pack.id}
              items={pasted.map((image, index) => ({
                path: image.dataUrl,
                label: `Pasted image ${index + 1}`,
              }))}
              initialIndex={Math.min(viewingPasted, pasted.length - 1)}
              onClose={() => {
                setViewingPasted(null);
                requestAnimationFrame(() => pastedTrigger.current?.focus());
              }}
            />
          )}
          <textarea
            ref={composerInput}
            aria-label="Message the agent"
            title={`${prediction && !working ? "Tab to use the suggestion · " : ""}Enter to send, or to queue while CatKit works · ${steerShortcut} to steer the running turn · ${stashShortcut} to stash · Shift+Enter for a new line · @ to mention a pack item · ↑ to bring back a sent message`}
            placeholder={
              working
                ? "Queue a message for when CatKit finishes…"
                : (prediction ?? "Message the agent…")
            }
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setCaret(event.target.selectionStart);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={composerKey}
            onPaste={onComposerPaste}
          />
          <div
            className="composer-toolbar"
            // A press on a folded composer's control keeps focus out, so the composer
            // doesn't open and move the control out from under the pointer.
            onMouseDown={(event) => {
              if (!event.currentTarget.parentElement?.contains(document.activeElement))
                event.preventDefault();
            }}
          >
            <button
              className="composer-icon-button"
              aria-label="Mention pack item"
              title="Mention pack item"
              type="button"
              ref={mentionButton}
              aria-expanded={tagOpen}
              onClick={toggleMention}
            >
              <AtSign size={17} />
            </button>
            <button
              className="composer-icon-button"
              aria-label="Add image or model to pack"
              title="Add image or model to pack"
              type="button"
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip size={17} />
            </button>
            {providers.openrouter && (
              <button
                type="button"
                className={
                  paidPreApproved
                    ? "composer-icon-button composer-paid-approved"
                    : "composer-icon-button"
                }
                aria-pressed={paidPreApproved}
                aria-label="Pre-approve paid generations"
                title={`${
                  paidPreApproved
                    ? "Paid generations run without asking, from your next message, within the daily limit if you set one. Click to ask again."
                    : "Paid generations ask for approval. Click to pre-approve them from your next message."
                }\nConcept images: ${setup.roles.images.model} (change in Agent setup → Advanced)`}
                onClick={() => setPaidPreApproved((value) => !value)}
              >
                {paidPreApproved ? (
                  <BadgeCheck size={17} aria-hidden="true" />
                ) : (
                  <CircleDollarSign size={17} aria-hidden="true" />
                )}
              </button>
            )}
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,.glb,.fbx,.vox,.md,.markdown,.pdf"
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files) onFiles(event.target.files);
                event.target.value = "";
              }}
            />
            <EffortPicker
              value={reasoning ?? "high"}
              recommended={recommendedReasoning[conductorProvider(model)]}
              onChange={(level) =>
                setup.setRoles({
                  ...setup.roles,
                  builder: { ...setup.roles.builder, reasoning: level },
                })
              }
            />
            <AgentSetupPicker setup={setup} providers={providers} />
            {working && hasDraft ? (
              <button
                className="composer-icon-button"
                type="submit"
                aria-label="Queue message"
                title={`Queue: sends when this turn finishes. ${steerShortcut} steers the running turn instead.`}
              >
                <ListPlus size={17} />
              </button>
            ) : null}
            <span ref={sendSlot} className="composer-send-slot">
              {agent.status === "streaming" || (agent.status === "resuming" && thread.sessionId) ? (
                <button
                  className="composer-send composer-stop"
                  type="button"
                  aria-label="Stop"
                  title={
                    queue.queued.length ? "Stop; queued messages wait until you resume" : "Stop"
                  }
                  onClick={runner.stop}
                >
                  <Square size={14} fill="currentColor" />
                </button>
              ) : working ? (
                !hasDraft && (
                  <button className="composer-send" type="button" aria-label="Sending" disabled>
                    <LoaderCircle size={15} className="spin" />
                  </button>
                )
              ) : (
                <button
                  className="composer-send composer-launch"
                  type="submit"
                  aria-label="Send"
                  title="Send"
                  disabled={!hasDraft || !eveReady}
                >
                  <span className="composer-send-face">
                    <ArrowUp size={18} strokeWidth={2.75} />
                  </span>
                </button>
              )}
            </span>
          </div>
        </form>
        {working && (
          <div className="composer-tip">
            <span>
              <kbd>Enter</kbd> queues · <kbd>{steerShortcut}</kbd> steers the running turn ·{" "}
              <kbd>{stashShortcut}</kbd> stashes
            </span>
          </div>
        )}
      </div>
    </aside>
  );
}

// Enough to fill the chat; a long history mounts above them over the next frames.
const transcriptBlocksPerFrame = 8;

/** The conversation. Typing and other composer state leave it alone. */
const ChatTranscript = memo(function ChatTranscript({
  blocks,
  pack,
  cardAfter,
}: {
  blocks: ChatBlock[];
  pack: Pack;
  /** A turn's Changes card when this block ends the turn. */
  cardAfter: (blockId: string) => ReactNode;
}) {
  const ids = useMemo(() => blocks.map((block) => block.id), [blocks]);
  const start = useStagedStart(ids, transcriptBlocksPerFrame);
  return blocks.slice(start).map((block) => (
    <Fragment key={block.id}>
      <ChatBlockView block={block} pack={pack} />
      {cardAfter(block.id)}
    </Fragment>
  ));
});

/**
 * A conversation picker row's model, effort and cost: a running conversation's as it
 * reports them, else its own saved setup and spend. One not opened since each kept
 * its own setup shows the model it last ran. Read only while the list is open.
 */
function ThreadDetail({
  packId,
  thread,
  live,
}: {
  packId: string;
  thread: ChatThread;
  live: ConversationDetail | undefined;
}) {
  if (live) return <ConversationDetailLine detail={live} />;
  const cost = threadCost(thread.spend);
  const builder = conversationRoles(conversationKey(packId, thread.id))?.builder;
  if (builder) return <ConversationDetailLine detail={{ ...builder, cost }} />;
  const ran = thread.usageByTurn?.at(-1)?.steps.findLast((step) => step.modelId)?.modelId;
  return ran ? <ConversationDetailLine detail={{ model: ran, cost }} /> : null;
}

/** Stream updates keep unchanged parts, so a block renders again only when its own parts change. */

function sameBlock(a: ChatBlock, b: ChatBlock): boolean {
  if (a.type === "compaction" || b.type === "compaction")
    return a.type === "compaction" && b.type === "compaction" && a.state === b.state;
  if (a.type === "message" && b.type === "message" && a.role !== b.role) return false;
  const before: readonly ChatPart[] = a.type === "activity" ? a.tools : a.parts;
  const after: readonly ChatPart[] = b.type === "activity" ? b.tools : b.parts;
  return (
    a.type === b.type &&
    before.length === after.length &&
    before.every((part, index) => part === after[index])
  );
}

const ChatBlockView = memo(
  function ChatBlockView({ block, pack }: { block: ChatBlock; pack: Pack }) {
    if (block.type === "compaction")
      return (
        <div className="chat-compaction" role="status">
          <span>
            {block.state === "running"
              ? "Summarizing earlier messages to free up context…"
              : "Earlier messages summarized to free up context"}
          </span>
        </div>
      );
    if (block.type === "activity") return <ToolActivity tools={block.tools} pack={pack} />;
    const followUp = block.role === "user" ? followUpText(block.parts) : null;
    if (followUp) return <FollowUpRow text={followUp} pack={pack} />;
    return (
      <div className={`chat-message ${block.role}`}>
        {block.role === "assistant" && (
          <div className="assistant-avatar">
            <img src={markIcon} alt="" />
          </div>
        )}
        <div className="chat-message-content">
          {block.parts.map((part, index) => (
            <MessagePart
              part={part}
              pack={pack}
              markdown={block.role === "assistant"}
              key={index}
            />
          ))}
        </div>
      </div>
    );
  },
  (previous, next) => previous.pack === next.pack && sameBlock(previous.block, next.block),
);

/** A row of the `@` menu: what is named, the tag it types, and how it is shown. */
type MentionItem = {
  id: string;
  label: string;
  detail: string;
  kind: string;
  /** Typed in place of the `@word`; another pack types nothing and adds a chip instead. */
  tag?: string;
  other?: PackSummary;
  thumbnail: MentionThumbnail;
};

type MentionThumbnail =
  | { type: "pack"; path: string | undefined }
  | { type: "other-pack"; pack: PackSummary }
  | { type: "model"; model: PackModel }
  | { type: "image"; path: string }
  | { type: "document" | "scene" };

function MentionThumbnail({ packId, thumbnail }: { packId: string; thumbnail: MentionThumbnail }) {
  switch (thumbnail.type) {
    case "pack":
      return thumbnail.path ? (
        <ReferenceMenuThumbnail packId={packId} path={thumbnail.path} />
      ) : (
        <span className="tag-thumbnail tag-thumbnail-icon">
          <Folder size={17} />
        </span>
      );
    case "other-pack":
      return (
        <PackThumbnail
          packId={thumbnail.pack.id}
          version={thumbnail.pack.updatedAt}
          className="tag-thumbnail tag-thumbnail-icon"
        />
      );
    case "model":
      return <ModelThumbnail packId={packId} model={thumbnail.model} className="tag-thumbnail" />;
    case "image":
      return <ReferenceMenuThumbnail packId={packId} path={thumbnail.path} />;
    case "document":
      return (
        <span className="tag-thumbnail tag-thumbnail-icon">
          <FileText size={17} />
        </span>
      );
    case "scene":
      return (
        <span className="tag-thumbnail tag-thumbnail-icon">
          <Layers3 size={17} />
        </span>
      );
  }
}

function ReferenceMenuThumbnail({ packId, path }: { packId: string; path: string }) {
  return (
    <span className="tag-thumbnail">
      <img src={assetUrl(packId, path)} alt="" loading="lazy" decoding="async" />
    </span>
  );
}

/** What `#catkit-artifact-<index>` links point at, for the message whose Markdown this is. */
const ArtifactLinks = createContext<(index: number, href: string) => ReactNode>(() => undefined);
const markdownPlugins = [remarkGfm];
// Module-level, so React keeps links and tables mounted from one render to the next.
const markdownComponents: Components = {
  img: ({ src, alt, title }) => (src ? <img src={src} alt={alt} title={title} /> : alt),
  a: function MarkdownLink({ href, children }) {
    const artifact = useContext(ArtifactLinks);
    const index = href?.match(/^#catkit-artifact-(\d+)$/)?.[1];
    const button = index === undefined ? undefined : artifact(Number(index), href!);
    if (button) return button;
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  },
  table: ({ children }) => (
    <div className="chat-table">
      <table>{children}</table>
    </div>
  ),
};

/** One top-level block, parsed again only when its own text changes. */
const MarkdownBlock = memo(function MarkdownBlock({ source }: { source: string }) {
  return (
    <Markdown
      urlTransform={chatUrl}
      remarkPlugins={markdownPlugins}
      components={markdownComponents}
    >
      {source}
    </Markdown>
  );
});

/**
 * A reply's Markdown. It renders block by block: while a reply streams, the blocks
 * before the last keep their text and are not parsed again, so each chunk costs the
 * length of one paragraph, not of the whole reply. Artifact links keep the index they
 * have in the whole message, so they resolve the same in any block. With the text and
 * linked artifacts unchanged, an earlier `artifact` renders the same buttons.
 */
const ChatMarkdown = memo(
  function ChatMarkdown({
    source,
    artifact,
  }: {
    source: string;
    /** What the artifact links point at, in order. */
    links: string;
    /** The preview button for an `#catkit-artifact-<index>` link, if it is one. */
    artifact(index: number, href: string): ReactNode;
  }) {
    // A stable context value, so a new `artifact` doesn't re-render the finished blocks.
    const latest = useRef(artifact);
    latest.current = artifact;
    const resolve = useMemo(() => (index: number, href: string) => latest.current(index, href), []);
    const blocks = splitMarkdownBlocks(source) ?? [source];
    return (
      <ArtifactLinks.Provider value={resolve}>
        {blocks.map((block, index) => (
          <MarkdownBlock source={block} key={index} />
        ))}
      </ArtifactLinks.Provider>
    );
  },
  (previous, next) => previous.source === next.source && previous.links === next.links,
);
/** The text of CatKit's automatic follow-up or resume, when this user turn is one. */
function followUpText(parts: readonly ChatPart[]): string | null {
  const first = parts[0];
  return parts.length === 1 && first?.type === "text" && isAutomaticMessage(first.text)
    ? first.text
    : null;
}

/** The time now, updated every second while `ticking`. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  return now;
}

/**
 * CatKit's automatic follow-up is CatKit speaking, not the user: a quiet system row with the
 * models it named, instead of a blue bubble. The full message opens on demand.
 */
function FollowUpRow({ text, pack }: { text: string; pack: Pack }) {
  const models = followUpModels(text, pack) ?? [];
  return (
    <details className="chat-followup">
      <summary>
        <Repeat2 size={13} aria-hidden="true" />
        <span>
          {text.startsWith(automaticRestartPrefix)
            ? "CatKit restarted mid-turn, so it asked the agent to pick up where it stopped"
            : text.startsWith(automaticResumePrefix)
              ? "The connection dropped, so CatKit resumed the turn"
              : `CatKit asked the agent to finish ${
                  models.length
                    ? `${models.length} ${models.length === 1 ? "model" : "models"}`
                    : "its work"
                }`}
        </span>
        {models.length > 0 && (
          <span className="chat-followup-models" aria-hidden="true">
            {models.slice(0, 8).map((model) => (
              <ModelThumbnail key={model.id} packId={pack.id} model={model} />
            ))}
          </span>
        )}
      </summary>
      <p>{text}</p>
    </details>
  );
}

function MessagePart({ part, pack, markdown }: { part: ChatPart; pack: Pack; markdown: boolean }) {
  const [activeImage, setActiveImage] = useState<string | null>(null);
  const imageTrigger = useRef<HTMLButtonElement | null>(null);

  if (part.type === "text") {
    const images: CaptureItem[] = [];
    const models: Array<{ modelId: string; label: string }> = [];
    const pieces = splitArtifactLinks(part.text, pack);
    for (const piece of pieces) {
      if (piece.type === "image" && !images.some((image) => image.path === piece.path))
        images.push({ path: piece.path, label: piece.label });
      if (piece.type === "model" && !models.some((model) => model.modelId === piece.modelId))
        models.push(piece);
    }
    const artifactButton = (piece: Exclude<(typeof pieces)[number], { type: "text" }>, key: Key) =>
      piece.type === "image" ? (
        <button
          key={key}
          type="button"
          className="chat-artifact-link"
          onClick={(event) => {
            imageTrigger.current = event.currentTarget;
            setActiveImage(piece.path);
          }}
        >
          {piece.label}
        </button>
      ) : piece.type === "film" ? (
        <button
          key={key}
          type="button"
          className="chat-artifact-link"
          title="Show the film in its folder"
          onClick={() => void window.catkit.showCapture(pack.id, piece.path)}
        >
          {piece.label}
        </button>
      ) : (
        <button
          key={key}
          type="button"
          className="chat-artifact-link"
          onClick={(event) => {
            const preview = event.currentTarget
              .closest(".chat-text")
              ?.nextElementSibling?.querySelector<HTMLElement>(
                `[data-model-id="${piece.modelId}"]`,
              );
            preview?.scrollIntoView({ block: "nearest", behavior: "smooth" });
            preview?.focus({ preventScroll: true });
          }}
        >
          {piece.label}
        </button>
      );
    const content = markdown ? (
      // Artifact paths become in-page links that render as the preview buttons.
      <ChatMarkdown
        source={pieces
          .map((piece, index) =>
            piece.type === "text"
              ? piece.text
              : `[${piece.label.replace(/[[\]\\]/g, "\\$&")}](#catkit-artifact-${index})`,
          )
          .join("")}
        links={pieces
          .flatMap((piece) =>
            piece.type === "text" ? [] : piece.type === "model" ? piece.modelId : piece.path,
          )
          .join("\n")}
        artifact={(index, href) => {
          const piece = pieces[index];
          return piece && piece.type !== "text" ? artifactButton(piece, href) : undefined;
        }}
      />
    ) : (
      pieces.map((piece, index) =>
        piece.type === "text" ? (
          <UserMessageText key={index} text={piece.text} pack={pack} />
        ) : (
          artifactButton(piece, index)
        ),
      )
    );

    return (
      <>
        <div className={markdown ? "chat-text chat-markdown" : "chat-text"}>{content}</div>
        {(images.length > 0 || models.length > 0) && (
          <div className="chat-image-attachments">
            {models.map((model) => (
              <div key={model.modelId} data-model-id={model.modelId} tabIndex={-1}>
                <ChatModelPreview
                  packId={pack.id}
                  model={pack.models.find((item) => item.id === model.modelId)!}
                  label={model.label}
                />
              </div>
            ))}
            {images.map((image) => (
              <ChatAttachmentPreview
                key={image.path}
                packId={pack.id}
                image={image}
                onOpen={(trigger) => {
                  imageTrigger.current = trigger;
                  setActiveImage(image.path);
                }}
              />
            ))}
          </div>
        )}
        {activeImage && (
          <CaptureLightbox
            packId={pack.id}
            items={images}
            initialIndex={Math.max(
              0,
              images.findIndex((image) => image.path === activeImage),
            )}
            onClose={() => {
              setActiveImage(null);
              requestAnimationFrame(() => imageTrigger.current?.focus());
            }}
          />
        )}
      </>
    );
  }
  if (part.type === "file")
    return (
      <div className="chat-file">
        <Paperclip size={13} />
        {part.filename ?? "Attachment"}
      </div>
    );
  if (part.type === "tool") return <ToolActivity tools={[part]} pack={pack} />;
  if (part.type === "authorization")
    return (
      <div className="chat-approval">
        <strong>{part.name}</strong>
        <p>{part.description}</p>
        {part.url && (
          <a href={part.url} target="_blank" rel="noreferrer">
            Connect {part.name}
          </a>
        )}
      </div>
    );
  return null;
}

function ChatAttachmentPreview({
  packId,
  image,
  onOpen,
}: {
  packId: string;
  image: CaptureItem;
  onOpen(trigger: HTMLButtonElement): void;
}) {
  const { url, error, onError } = useCaptureAsset(packId, image.path);
  return (
    <button
      type="button"
      className="chat-attachment-preview"
      aria-label={`View ${image.label}`}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      {error ? (
        <span className="chat-attachment-status" role="status">
          Image unavailable
        </span>
      ) : (
        <img src={url} alt={image.label} loading="lazy" decoding="async" onError={onError} />
      )}
    </button>
  );
}

/** The chat's empty state asks for Blender first, since models are built in it. */
function BlenderNotice() {
  return (
    <div className="chat-intro-blender">
      <img src={connectionLogos.blender} alt="" draggable={false} />
      <div>
        <strong>Install Blender first</strong>
        <p>CatKit builds, inspects and renders models in Blender, which is free.</p>
      </div>
      <a className="small-button" href={blenderDownload} target="_blank" rel="noreferrer">
        Get Blender
      </a>
    </div>
  );
}
