import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error jsdom ships no types, and @types/jsdom isn't installed.
import { JSDOM } from "jsdom";
import { createServer, type ViteDevServer } from "vite";
import { chatThreadHeader } from "../src/shared/chat-memory.ts";
import type { ChatEntry, Pack } from "../src/shared/pack.ts";
import type { TurnOutcome } from "../src/shared/turn-changes.ts";

/**
 * ThreadRunner in a DOM, against a fake Eve: a conversation that ends its turn in
 * the background with a model still in progress must keep its runner, send its
 * automatic follow-up from it, and only then settle and be released.
 */

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const packId = "11111111-1111-4111-8111-111111111111";
const threadId = "22222222-2222-4222-8222-222222222222";
const modelId = "33333333-3333-4333-8333-333333333333";
const origin = "http://eve.test";

let server: ViteDevServer;
type Dom = {
  window: Window & typeof globalThis & { close(): void };
};
let dom: Dom;

type Session = {
  id: string;
  /** The conversation that created it, from the request's thread header. */
  threadId: string | null;
  bodies: unknown[];
  push(event: object): void;
  readers: number;
};

/** Eve's HTTP surface: sessions, their event streams, status, cancel and predictions. */
function fakeEve() {
  const sessions = new Map<string, Session>();
  const created: Session[] = [];
  const cancelled: string[] = [];
  const predictions: unknown[] = [];
  const streams = new Map<string, Set<ReadableStreamDefaultController<Uint8Array>>>();
  const backlog = new Map<string, string[]>();
  let open = 0;
  let streamsDown = false;
  // What the status route reports: Eve's server process started when this fake did.
  const state = {
    startedAt: Date.now(),
    status: (_id: string): string => "running",
  };
  // A test's own answer, which replaces `state`'s.
  let statusReply: (() => Response) | null = null;
  const encoder = new TextEncoder();
  const session = (id: string): Session => {
    let found = sessions.get(id);
    if (!found) {
      found = {
        id,
        threadId: null,
        bodies: [],
        readers: 0,
        push(event) {
          const line = `${JSON.stringify(event)}\n`;
          backlog.set(id, [...(backlog.get(id) ?? []), line]);
          for (const controller of streams.get(id) ?? []) controller.enqueue(encoder.encode(line));
        },
      };
      sessions.set(id, found);
    }
    return found;
  };
  const fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    if (method === "POST" && url.pathname === "/eve/v1/session") {
      const item = session(`wrun_test${created.length + 1}`);
      item.threadId = new Headers(init.headers).get(chatThreadHeader);
      item.bodies.push(JSON.parse(String(init.body)));
      created.push(item);
      return Response.json({ sessionId: item.id });
    }
    const stream = url.pathname.match(/^\/eve\/v1\/session\/([^/]+)\/stream$/);
    if (stream && streamsDown) return new Response("unavailable", { status: 503 });
    if (stream) {
      const id = stream[1]!;
      const start = Number(url.searchParams.get("startIndex") ?? 0);
      const signal = init.signal;
      let held: ReadableStreamDefaultController<Uint8Array> | undefined;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          held = controller;
          for (const line of (backlog.get(id) ?? []).slice(start))
            controller.enqueue(encoder.encode(line));
          if (!streams.has(id)) streams.set(id, new Set());
          streams.get(id)!.add(controller);
          open += 1;
          session(id).readers += 1;
          signal?.addEventListener("abort", () => {
            streams.get(id)?.delete(controller);
            open -= 1;
            session(id).readers -= 1;
            controller.error(signal.reason);
          });
        },
        cancel() {
          if (held) streams.get(id)?.delete(held);
        },
      });
      return new Response(body);
    }
    const post = url.pathname.match(/^\/eve\/v1\/session\/([^/]+)$/);
    if (post && method === "POST") {
      session(post[1]!).bodies.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith("/cancel")) {
      cancelled.push(url.pathname.split("/")[4]!);
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith("/status"))
      return statusReply
        ? statusReply()
        : Response.json({
            status: state.status(url.pathname.split("/")[4]!),
            startedAt: state.startedAt,
          });
    if (url.pathname === "/catkit/v1/composer-prediction") {
      predictions.push(JSON.parse(String(init.body)));
      return Response.json({ text: null });
    }
    return new Response("not found", { status: 404 });
  };
  return {
    fetch,
    created,
    cancelled,
    predictions,
    session,
    state,
    /** Drop every open stream and refuse new ones until `streamsUp`. */
    streamsDown() {
      streamsDown = true;
      for (const set of streams.values())
        for (const controller of set) controller.error(new Error("connection lost"));
      streams.clear();
    },
    streamsUp() {
      streamsDown = false;
    },
    /** What Eve's session status route answers next; it may throw, as a dropped connection does. */
    answerStatusWith(reply: () => Response) {
      statusReply = reply;
    },
    get openStreams() {
      return open;
    },
  };
}

/**
 * CatKit's turn records, kept in memory: which turns started, in which conversation,
 * and how each closed.
 */
function fakeTurns(open?: { id: string; startedAt: string; threadId?: string }) {
  const started: Array<{ threadId: string; id: string }> = [];
  const outcomes = new Map<string, TurnOutcome>();
  const opened = new Set<string>(open ? [open.id] : []);
  return {
    started,
    outcomes,
    /** The turns a conversation started, oldest first. */
    startedIn: (threadId: string) =>
      started.filter((item) => item.threadId === threadId).map((item) => item.id),
    catkit: {
      startTurn: async (_pack: string, threadId: string, id: string) => {
        started.push({ threadId, id });
        opened.add(id);
      },
      endTurn: async (_pack: string, _thread: string, id: string, outcome: TurnOutcome) => {
        if (!opened.delete(id)) return false;
        outcomes.set(id, outcome);
        return true;
      },
      // Only its own conversation's: a runner left by an earlier test may ask too.
      openTurn: async (_pack: string, threadId: string) =>
        open && opened.has(open.id) && (!open.threadId || open.threadId === threadId)
          ? { id: open.id, startedAt: open.startedAt }
          : null,
      listTurns: async () =>
        [...outcomes].map(([id, outcome]) => ({
          id,
          startedAt: "",
          outcome,
          undone: false,
          skipped: [],
          changes: [],
        })),
    },
  };
}

/** A user message's text as Eve reports it, naming the CatKit turn it belongs to. */
const said = (catkitTurnId: string, text = "Carry on") =>
  `<catkit-context>\n${JSON.stringify({ catkitTurnId })}\n</catkit-context>\n${text}`;

/** `turnId`: the turn whose tools saved the revisions, as the follow-up requires. */
function samplePack(revisions: number, status: "in-progress" | "ready", turnId?: string): Pack {
  return {
    id: packId,
    name: "Stone Golems",
    styleNotes: "",
    references: [],
    models: [
      {
        id: modelId,
        name: "Iron Helm",
        brief: "",
        tags: [],
        status,
        references: [],
        selectedRevisionId: null,
        revisions: Array.from({ length: revisions }, (_, index) => ({
          id: `44444444-4444-4444-8444-44444444444${index}`,
          path: `models/${modelId}/${index}.glb`,
          source: "blender",
          note: "",
          createdAt: "",
          threadId,
          ...(turnId && { turnId }),
        })),
      },
    ],
    scenes: [],
    captures: [],
    threads: [
      {
        id: threadId,
        title: "Golems",
        scope: { kind: "pack" },
        createdAt: "",
        updatedAt: "",
        sessionId: null,
        chat: [],
      },
    ],
    activeThreadId: threadId,
    createdAt: "",
    updatedAt: "",
  } as unknown as Pack;
}

/** One event of Eve's session stream, stored as its own line. */
const event = (type: string, data: Record<string, unknown> = {}, at = new Date()) => ({
  at: at.toISOString(),
  facts: [{ type, data }],
});
/** A message a turn took in. */
const received = (text: string) =>
  event("delivery.consumed", {
    deliveryId: crypto.randomUUID(),
    turnId: "turn",
    parts: [{ kind: "text", text }],
  });

async function until(check: () => boolean, label: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

before(async () => {
  dom = new JSDOM("<!doctype html><div id=root></div>", { url: "http://catkit.test/" }) as Dom;
  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: dom.window.navigator,
    configurable: true,
  });
  server = await createServer({
    root,
    configFile: false,
    logLevel: "error",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: {
      alias: {
        "@shared": path.join(root, "src/shared"),
        "@": path.join(root, "src/renderer"),
      },
    },
  });
});

after(async () => {
  await server?.close();
  dom?.window.close();
});

test("a background conversation keeps its runner through its automatic follow-up", async () => {
  const eve = fakeEve();
  const turns = fakeTurns();
  let pack = samplePack(0, "ready");
  const saved: string[] = [];
  Object.assign(dom.window, {
    fetch: eve.fetch,
    catkit: {
      eveOrigin: origin,
      eveRelayOrigins: [origin],
      eveToken: async () => "token",
      getPackText: async () => JSON.stringify(pack),
      listPacks: async () => [],
      readAsset: async () => "data:image/png;base64,",
      setThreadSession: async (_pack: string, _thread: string, id: string | null) => {
        saved.push(`session ${id}`);
      },
      appendThreadChat: async () => {},
      recordThreadUsage: async () => pack.threads![0]!,
      recordThreadImageCost: async () => pack.threads![0]!,
      recordThreadCallUsage: async () => pack.threads![0]!,
      ...turns.catkit,
    },
  });
  globalThis.fetch = eve.fetch as typeof fetch;
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  // Loaded through Vite, which resolves the renderer's aliases and JSX; the
  // registry is the pure module's type, and the runners a plain component.
  type Registry = ReturnType<
    typeof import("../src/renderer/conversation-registry.ts").createRegistry
  >;
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: Registry;
    conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
  };
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  const key = conversationKey(packId, threadId);
  const attention: string[] = [];
  conversations.onAttention((item) => attention.push(item.kind));
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  const hide = conversations.show(packId, threadId);
  await act(async () => {
    reactRoot.render(
      createElement(ConversationRunners, {
        eveReady: true,
        providers: { blender: true },
      }),
    );
  });
  await until(() => conversations.api(key) !== null, "the runner");
  type Runner = { sendNow(item: { id: string; text: string }): Promise<void> };
  const runner = () => conversations.api(key) as Runner;
  await act(() => runner().sendNow({ id: "first", text: "Build the Iron Helm" }));
  await until(() => eve.created.length === 1, "the first session");
  const first = eve.created[0]!;

  // The user moves to another conversation while the turn runs.
  await act(async () => hide());
  await act(async () => {
    first.push(event("turn.started", { turnId: "t1" }));
  });
  // The turn saves a revision but leaves the model in progress, then ends.
  pack = samplePack(1, "in-progress", turns.started[0]!.id);
  await act(async () => {
    first.push(event("turn.settled", { turnId: "t1", outcome: "completed" }));
  });

  // The runner stays, and its follow-up starts a fresh session from it.
  await until(() => eve.created.length === 2, "the automatic follow-up");
  const followUp = eve.created[1]!;
  assert.match(JSON.stringify(followUp.bodies[0]), /Automatic follow-up from CatKit/);
  assert.equal(conversations.live().length, 1, "the runner was kept for its follow-up");
  const status = () => conversations.statuses().find((item) => item.threadId === threadId);
  await until(() => status()?.state === "running", "the follow-up shown as running");
  assert.deepEqual(attention, [], "nothing called it finished while it followed up");
  await until(() => followUp.readers === 1, "the follow-up's stream");

  // The follow-up's turn ends with the model ready: now it settles and is released.
  pack = samplePack(2, "ready", turns.started[1]!.id);
  await act(async () => {
    followUp.push(event("turn.started", { turnId: "t2" }));
    followUp.push(event("turn.settled", { turnId: "t2", outcome: "completed" }));
  });
  await until(() => conversations.live().length === 0, "the settled runner's release");
  assert.deepEqual(attention, ["finished"]);
  assert.equal(status()?.state, "finished");
  // Its streams closed with it, and a hidden conversation asks for no suggestion.
  await until(() => eve.openStreams === 0, "the streams to close");
  assert.equal(eve.predictions.length, 0);
  assert.equal(saved.at(-1), "session wrun_test2");
  await act(async () => reactRoot.unmount());
});

const carts = "55555555-5555-4555-8555-555555555555";
const magic = "66666666-6666-4666-8666-666666666666";
const cart = "77777777-7777-4777-8777-777777777777";
const crystal = "88888888-8888-4888-8888-888888888888";

/** Stone Golems with two conversations and one model each is working on. */
function twoConversations(
  models: Array<{ id: string; name: string; status: string; savedIn: string[] }>,
) {
  const base = samplePack(0, "ready");
  return {
    ...base,
    models: models.map((model) => ({
      id: model.id,
      name: model.name,
      brief: "",
      tags: [],
      status: model.status,
      references: [],
      selectedRevisionId: null,
      revisions: model.savedIn.map((turnId, index) => ({
        id: `${model.id.slice(0, 35)}${index}`,
        path: `models/${model.id}/${index}.glb`,
        source: "blender",
        note: "",
        createdAt: "",
        turnId,
      })),
    })),
    threads: [carts, magic].map((id) => ({
      id,
      title: id === carts ? "Carts" : "Magic items",
      scope: { kind: "pack" },
      createdAt: "",
      updatedAt: "",
      sessionId: null,
      chat: [],
    })),
  } as unknown as Pack;
}

test("a follow-up never asks for a model another conversation revised during the turn", async () => {
  const eve = fakeEve();
  const turns = fakeTurns();
  const earlier = crypto.randomUUID();
  let pack = twoConversations([
    { id: cart, name: "Hay Cart", status: "in-progress", savedIn: [earlier] },
    { id: crystal, name: "Blue Crystal Cluster", status: "ready", savedIn: [earlier] },
  ]);
  Object.assign(dom.window, {
    fetch: eve.fetch,
    catkit: {
      eveOrigin: origin,
      eveRelayOrigins: [origin],
      eveToken: async () => "token",
      getPackText: async () => JSON.stringify(pack),
      listPacks: async () => [],
      readAsset: async () => "data:image/png;base64,",
      setThreadSession: async () => {},
      appendThreadChat: async () => {},
      recordThreadUsage: async () => pack.threads![0]!,
      recordThreadImageCost: async () => pack.threads![0]!,
      recordThreadCallUsage: async () => pack.threads![0]!,
      ...turns.catkit,
    },
  });
  globalThis.fetch = eve.fetch as typeof fetch;
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  type Registry = ReturnType<
    typeof import("../src/renderer/conversation-registry.ts").createRegistry
  >;
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: Registry;
    conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
  };
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  type Runner = { sendNow(item: { id: string; text: string }): Promise<void> };
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  await act(async () => {
    reactRoot.render(
      createElement(ConversationRunners, { eveReady: true, providers: { blender: true } }),
    );
  });
  /** Show a conversation, send its request, then leave it working in the background. */
  const start = async (threadId: string, text: string) => {
    const hide = conversations.show(packId, threadId);
    const key = conversationKey(packId, threadId);
    await until(() => conversations.api(key) !== null, `the ${threadId} runner`);
    await act(() => (conversations.api(key) as Runner).sendNow({ id: threadId, text }));
    await act(async () => hide());
  };
  await start(carts, "Rework both carts");
  await start(magic, "Rebuild the magic items M04 to M12");
  await until(() => eve.created.length === 2, "both sessions");
  const [cartTurn, magicTurn] = eve.created as [Session, Session];
  assert.equal(cartTurn.threadId, carts);
  assert.equal(magicTurn.threadId, magic);
  await act(async () => {
    cartTurn.push(event("turn.started", { turnId: "a1" }));
    magicTurn.push(event("turn.started", { turnId: "b1" }));
  });

  // While the Carts turn runs, Magic items revises the crystal and leaves it in progress;
  // the Carts turn finishes its own model.
  const [cartTurnId] = turns.startedIn(carts);
  const [magicTurnId] = turns.startedIn(magic);
  pack = twoConversations([
    { id: cart, name: "Hay Cart", status: "ready", savedIn: [earlier, cartTurnId!] },
    {
      id: crystal,
      name: "Blue Crystal Cluster",
      status: "in-progress",
      savedIn: [earlier, magicTurnId!],
    },
  ]);
  await act(async () => {
    cartTurn.push(event("turn.settled", { turnId: "a1", outcome: "completed" }));
  });
  const live = () => conversations.live().map((item) => item.threadId);
  await until(() => !live().includes(carts), "the Carts runner to settle");
  const sentBy = (threadId: string) => eve.created.filter((item) => item.threadId === threadId);
  assert.equal(sentBy(carts).length, 1, "the Carts conversation sent no follow-up");
  assert.doesNotMatch(JSON.stringify(sentBy(carts).map((item) => item.bodies)), /Blue Crystal/);

  // Magic items' own turn ends with M06 in progress: its follow-up asks for M06.
  await act(async () => {
    magicTurn.push(event("turn.settled", { turnId: "b1", outcome: "completed" }));
  });
  await until(() => sentBy(magic).length === 2, "the Magic items follow-up");
  assert.match(
    JSON.stringify(sentBy(magic)[1]!.bodies[0]),
    /Automatic follow-up from CatKit\) Blue Crystal Cluster \([0-9a-f-]{36}\) is still in progress/,
  );
  assert.deepEqual(live(), [magic]);
  await act(async () => reactRoot.unmount());
});

test("a turn whose model connection dropped resumes once by itself, never for a usage limit", async () => {
  const eve = fakeEve();
  const pack = samplePack(0, "ready");
  Object.assign(dom.window, {
    fetch: eve.fetch,
    catkit: {
      eveOrigin: origin,
      eveRelayOrigins: [origin],
      eveToken: async () => "token",
      getPackText: async () => JSON.stringify(pack),
      listPacks: async () => [],
      readAsset: async () => "data:image/png;base64,",
      // Saved, so a remounted runner replays the session's last failure.
      setThreadSession: async (_pack: string, id: string, sessionId: string | null) => {
        const thread = pack.threads?.find((item) => item.id === id);
        if (thread) thread.sessionId = sessionId;
      },
      appendThreadChat: async () => {},
      recordThreadUsage: async () => pack.threads![0]!,
      recordThreadImageCost: async () => pack.threads![0]!,
      recordThreadCallUsage: async () => pack.threads![0]!,
      ...fakeTurns().catkit,
    },
  });
  globalThis.fetch = eve.fetch as typeof fetch;
  // The resume waits 30 s; here it waits 20 ms.
  const { automaticResumeDelayMs } = await import("../src/shared/chat-continuation.ts");
  const windowTimeout = dom.window.setTimeout;
  dom.window.setTimeout = ((handler: () => void, ms?: number) =>
    windowTimeout(handler, ms === automaticResumeDelayMs ? 20 : ms)) as typeof setTimeout;
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  type Registry = ReturnType<
    typeof import("../src/renderer/conversation-registry.ts").createRegistry
  >;
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: Registry;
    conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
  };
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  const key = conversationKey(packId, threadId);
  const attention: string[] = [];
  // The registry is shared with the tests above; count only this conversation.
  const stopListening = conversations.onAttention(
    (item) => void (item.status.threadId === threadId && attention.push(item.kind)),
  );
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  const status = () => conversations.statuses().find((item) => item.threadId === threadId);
  type Runner = { sendNow(item: { id: string; text: string }): Promise<void> };
  const dropped = {
    code: "MODEL_CALL_FAILED",
    message:
      "Lost the connection to the model and couldn't reconnect after 8 attempts. Last error: Cannot connect to API: read ECONNRESET",
  };
  try {
    let hide = conversations.show(packId, threadId);
    await act(async () => {
      reactRoot.render(
        createElement(ConversationRunners, { eveReady: true, providers: { blender: true } }),
      );
    });
    await until(() => conversations.api(key) !== null, "the runner");
    await act(() =>
      (conversations.api(key) as Runner).sendNow({ id: "first", text: "Build the golems" }),
    );
    await until(() => eve.created.length === 1, "the first session");
    const first = eve.created[0]!;
    await act(async () => hide());
    await act(async () => {
      first.push(event("turn.started", { turnId: "t1" }));
      first.push(event("turn.settled", { turnId: "t1", outcome: "failed", error: dropped }));
    });

    // The hidden conversation keeps its runner and resumes in a fresh session.
    await until(() => eve.created.length === 2, "the automatic resume");
    assert.match(JSON.stringify(eve.created[1]!.bodies[0]), /Automatic resume from CatKit/);
    assert.deepEqual(attention, [], "nothing called it failed while it resumed");
    const resumed = eve.created[1]!;
    await until(() => resumed.readers === 1, "the resume's stream");

    // A second drop in the same request is left for the user.
    await act(async () => {
      resumed.push(event("turn.started", { turnId: "t2" }));
      resumed.push(event("turn.settled", { turnId: "t2", outcome: "failed", error: dropped }));
    });
    await until(() => conversations.live().length === 0, "the failed runner's release");
    assert.equal(eve.created.length, 2);
    assert.deepEqual(attention, ["failed"]);
    assert.equal(status()?.state, "failed");

    // The user's next message allows one more resume, but a usage limit never resumes.
    hide = conversations.show(packId, threadId);
    await until(() => conversations.api(key) !== null, "the runner again");
    // Remounting replays the declined failure; it doesn't start another resume.
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(eve.created.length, 2, "a remount did not resume again");
    await act(() => (conversations.api(key) as Runner).sendNow({ id: "second", text: "Carry on" }));
    await until(() => eve.created.length === 3, "the third session");
    const third = eve.created[2]!;
    await act(async () => hide());
    await act(async () => {
      third.push(event("turn.started", { turnId: "t3" }));
      third.push(
        event("turn.settled", {
          turnId: "t3",
          outcome: "failed",
          error: { code: "MODEL_CALL_FAILED", message: "The usage limit has been reached" },
        }),
      );
    });
    await until(() => conversations.live().length === 0, "the usage-limited runner's release");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(eve.created.length, 3, "the usage limit was not resumed");
  } finally {
    stopListening();
    dom.window.setTimeout = windowTimeout;
    await act(async () => reactRoot.unmount());
  }
});

/**
 * CatKit relaunches into a saved conversation whose session Eve replays, with the window
 * behind another one. `backlog` is what the session recorded before the relaunch.
 */
async function relaunchedConversation(
  backlog: Array<{ type: string; data?: Record<string, unknown> }>,
  run: (conversation: {
    eve: ReturnType<typeof fakeEve>;
    session: Session;
    attention: string[];
    act: (callback: () => Promise<void>) => Promise<void>;
    status: () => { state: string } | undefined;
  }) => Promise<void>,
) {
  const eve = fakeEve();
  const pack = samplePack(0, "ready");
  pack.threads![0]!.sessionId = "wrun_old";
  Object.assign(dom.window, {
    fetch: eve.fetch,
    catkit: {
      eveOrigin: origin,
      eveRelayOrigins: [origin],
      eveToken: async () => "token",
      getPackText: async () => JSON.stringify(pack),
      listPacks: async () => [],
      readAsset: async () => "data:image/png;base64,",
      setThreadSession: async () => pack,
      appendThreadChat: async () => pack,
      recordThreadUsage: async () => pack,
      recordThreadImageCost: async () => pack,
      recordThreadCallUsage: async () => pack,
      ...fakeTurns().catkit,
    },
  });
  globalThis.fetch = eve.fetch as typeof fetch;
  const session = eve.session("wrun_old");
  // Recorded long before CatKit opened its stream.
  const earlier = new Date(Date.now() - 60 * 60_000);
  for (const item of backlog) session.push(event(item.type, item.data, earlier));
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  type Registry = ReturnType<
    typeof import("../src/renderer/conversation-registry.ts").createRegistry
  >;
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: Registry;
    conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
  };
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  const key = conversationKey(packId, threadId);
  const attention: string[] = [];
  const stopListening = conversations.onAttention(
    (item) => void (item.status.threadId === threadId && attention.push(item.kind)),
  );
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  // The conversation is the one shown, and jsdom's window has no focus.
  const hide = conversations.show(packId, threadId);
  try {
    await act(async () => {
      reactRoot.render(
        createElement(ConversationRunners, { eveReady: true, providers: { blender: true } }),
      );
    });
    await until(() => conversations.api(key) !== null, "the runner");
    await until(() => session.readers === 1, "the replay's stream");
    // Let the replay play out.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
    await run({
      eve,
      session,
      attention,
      act,
      status: () => conversations.statuses().find((item) => item.threadId === threadId),
    });
  } finally {
    stopListening();
    hide();
    await act(async () => reactRoot.unmount());
  }
}

test("replaying a settled conversation after a relaunch raises no notification", async () => {
  await relaunchedConversation(
    [
      { type: "turn.started", data: { turnId: "old" } },
      { type: "turn.settled", data: { turnId: "old", outcome: "completed" } },
    ],
    async ({ attention }) => {
      assert.deepEqual(attention, []);
    },
  );
});

test("replaying a conversation that failed earlier raises no failure notification", async () => {
  await relaunchedConversation(
    [
      { type: "turn.started", data: { turnId: "old" } },
      {
        type: "turn.settled",
        data: {
          turnId: "old",
          outcome: "failed",
          error: { code: "MODEL_CALL_FAILED", message: "No" },
        },
      },
    ],
    async ({ attention }) => {
      assert.deepEqual(attention, []);
    },
  );
});

test("a conversation restored mid-turn still reports finished when its live turn completes", async () => {
  await relaunchedConversation(
    [{ type: "turn.started", data: { turnId: "old" } }],
    async ({ attention, session, act, status }) => {
      assert.deepEqual(attention, [], "replaying the open turn is not finishing it");
      assert.equal(status()?.state, "running");
      // The turn carries on live, then ends.
      await act(async () => {
        session.push(event("model.requested", { runId: "run_0", owner: { turnId: "old" } }));
      });
      await act(async () => {
        session.push(event("turn.settled", { turnId: "old", outcome: "completed" }));
      });
      await until(() => attention.length > 0, "the live turn's notification");
      assert.deepEqual(attention, ["finished"]);
    },
  );
});

test("a Blender wait is dropped when the status check stops answering", async () => {
  const eve = fakeEve();
  const pack = samplePack(0, "ready");
  Object.assign(dom.window, {
    fetch: eve.fetch,
    catkit: {
      eveOrigin: origin,
      eveRelayOrigins: [origin],
      eveToken: async () => "token",
      getPackText: async () => JSON.stringify(pack),
      listPacks: async () => [],
      readAsset: async () => "data:image/png;base64,",
      setThreadSession: async () => pack,
      appendThreadChat: async () => pack,
      recordThreadUsage: async () => pack,
      recordThreadImageCost: async () => pack,
      recordThreadCallUsage: async () => pack,
      ...fakeTurns().catkit,
    },
  });
  globalThis.fetch = eve.fetch as typeof fetch;
  // The status check runs every 10 s; here every 20 ms.
  const windowInterval = dom.window.setInterval;
  dom.window.setInterval = ((handler: () => void, ms?: number) =>
    windowInterval(handler, ms === 10_000 ? 20 : ms)) as typeof setInterval;
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  type Registry = ReturnType<
    typeof import("../src/renderer/conversation-registry.ts").createRegistry
  >;
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: Registry;
    conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
  };
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  const key = conversationKey(packId, threadId);
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  const waiting = () =>
    conversations.statuses().find((item) => item.threadId === threadId)?.blenderWait;
  type Runner = { sendNow(item: { id: string; text: string }): Promise<void> };
  const hide = conversations.show(packId, threadId);
  try {
    await act(async () => {
      reactRoot.render(
        createElement(ConversationRunners, { eveReady: true, providers: { blender: true } }),
      );
    });
    await until(() => conversations.api(key) !== null, "the runner");
    await act(() =>
      (conversations.api(key) as Runner).sendNow({ id: "first", text: "Build the golems" }),
    );
    await until(() => eve.created.length === 1, "the first session");
    await act(async () => {
      eve.created[0]!.push(event("turn.started", { turnId: "t1" }));
    });
    const queued = () =>
      Response.json({ status: "running", blender: { running: false, ahead: 1, label: "Crate" } });
    eve.answerStatusWith(queued);
    await until(() => waiting()?.ahead === 1, "the Blender wait");
    // The same wait on later checks keeps its object, so the step lists don't render again.
    const shown = () =>
      (conversations.api(key) as { agent: { blenderWait: object } }).agent.blenderWait;
    const first = shown();
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(shown(), first, "an unchanged wait is the same object");
    // Without an answer the wait is unknown, so the quiet warning is no longer held off.
    eve.answerStatusWith(() => new Response("down", { status: 503 }));
    await until(() => waiting() === undefined, "the wait to clear on a failed check");
    eve.answerStatusWith(queued);
    await until(() => waiting()?.ahead === 1, "the Blender wait again");
    eve.answerStatusWith(() => {
      throw new TypeError("fetch failed");
    });
    await until(() => waiting() === undefined, "the wait to clear on a thrown check");
  } finally {
    dom.window.setInterval = windowInterval;
    hide();
    await act(async () => reactRoot.unmount());
  }
});

test("a turn that carries on after a restart still gets its automatic follow-up", async () => {
  const eve = fakeEve();
  // CatKit closed mid-turn: the thread keeps its session, and the turn's record is open.
  // Its own conversation, so runners left by earlier tests don't answer.
  const thread = crypto.randomUUID();
  const open = { id: "99999999-9999-4999-8999-999999999999", startedAt: "", threadId: thread };
  const resumed = eve.session("wrun_resumed");
  resumed.push(event("turn.started", { turnId: "t1" }));
  resumed.push(received(said(open.id, "Build the helm")));
  const turns = fakeTurns(open);
  let pack = samplePack(0, "ready");
  pack.threads![0]!.id = thread;
  pack.threads![0]!.sessionId = "wrun_resumed";
  Object.assign(dom.window, {
    fetch: eve.fetch,
    catkit: {
      eveOrigin: origin,
      eveRelayOrigins: [origin],
      eveToken: async () => "token",
      getPackText: async () => JSON.stringify(pack),
      listPacks: async () => [],
      readAsset: async () => "data:image/png;base64,",
      setThreadSession: async () => pack,
      appendThreadChat: async () => pack,
      recordThreadUsage: async () => pack,
      recordThreadImageCost: async () => pack,
      recordThreadCallUsage: async () => pack,
      ...turns.catkit,
    },
  });
  globalThis.fetch = eve.fetch as typeof fetch;
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  type Registry = ReturnType<
    typeof import("../src/renderer/conversation-registry.ts").createRegistry
  >;
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: Registry;
    conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
  };
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  const key = conversationKey(packId, thread);
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  const hide = conversations.show(packId, thread);
  try {
    await act(async () => {
      reactRoot.render(
        createElement(ConversationRunners, { eveReady: true, providers: { blender: true } }),
      );
    });
    await until(() => conversations.api(key) !== null, "the runner");
    await until(() => resumed.readers === 1, "the resumed stream");
    // The turn saves a revision, leaves the model in progress and ends.
    pack = samplePack(1, "in-progress", open.id);
    pack.threads![0]!.id = thread;
    pack.threads![0]!.sessionId = "wrun_resumed";
    await act(async () => {
      resumed.push(event("turn.settled", { turnId: "t1", outcome: "completed" }));
    });
    await until(() => eve.created.length === 1, "the automatic follow-up");
    assert.match(JSON.stringify(eve.created[0]!.bodies[0]), /Automatic follow-up from CatKit/);
    assert.equal(turns.outcomes.get(open.id), "completed", "its own agent turn was seen ending");
  } finally {
    await act(async () => hide());
    await act(async () => reactRoot.unmount());
  }
});

/**
 * The runners mounted against a fake Eve and CatKit, showing the sample pack's
 * conversation, given its own ID so runners left by earlier tests don't answer.
 */
async function mountRunners(
  eve: ReturnType<typeof fakeEve>,
  catkit: Record<string, unknown>,
  threadId: string,
) {
  const pack = () => (catkit.pack as () => Pack)();
  Object.assign(dom.window, {
    fetch: eve.fetch,
    catkit: {
      eveOrigin: origin,
      eveRelayOrigins: [origin],
      eveToken: async () => "token",
      getPackText: async () => JSON.stringify(pack()),
      listPacks: async () => [],
      readAsset: async () => "data:image/png;base64,",
      setThreadSession: async () => pack(),
      appendThreadChat: async () => pack(),
      recordThreadUsage: async () => pack(),
      recordThreadImageCost: async () => pack(),
      recordThreadCallUsage: async () => pack(),
      ...catkit,
    },
  });
  globalThis.fetch = eve.fetch as typeof fetch;
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  type Registry = ReturnType<
    typeof import("../src/renderer/conversation-registry.ts").createRegistry
  >;
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: Registry;
    conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
  };
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  const key = conversationKey(packId, threadId);
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  const hide = conversations.show(packId, threadId);
  await act(async () => {
    reactRoot.render(
      createElement(ConversationRunners, { eveReady: true, providers: { blender: true } }),
    );
  });
  await until(() => conversations.api(key) !== null, "the runner");
  type Runner = { sendNow(item: { id: string; text: string }): Promise<void> };
  return {
    act,
    runner: () => conversations.api(key) as Runner,
    close: async () => {
      await act(async () => hide());
      await act(async () => reactRoot.unmount());
    },
  };
}

test("a steer that starts an agent turn after the reply stays with its turn", async () => {
  const eve = fakeEve();
  const turns = fakeTurns();
  const pack = samplePack(0, "ready");
  const thread = (pack.threads![0]!.id = crypto.randomUUID());
  const saved: Array<{ text: string; turnId?: string }> = [];
  const ui = await mountRunners(
    eve,
    {
      pack: () => pack,
      appendThreadChat: async (
        _pack: string,
        _thread: string,
        entry: { text: string; turnId?: string },
      ) => {
        saved.push(entry);
        return pack;
      },
      ...turns.catkit,
    },
    thread,
  );
  try {
    await ui.act(() => ui.runner().sendNow({ id: "first", text: "Build the helm" }));
    await until(() => eve.created.length === 1, "the session");
    const session = eve.created[0]!;
    const [first] = turns.startedIn(thread);
    await ui.act(async () => {
      session.push(event("turn.started", { turnId: "t1" }));
      session.push(received(said(first!, "Build the helm")));
      session.push(event("turn.settled", { turnId: "t1", outcome: "completed" }));
    });
    await until(() => turns.outcomes.get(first!) === "completed", "the first turn to close");

    // A steer Eve held past the reply starts an agent turn of its own in the same
    // session, still naming the first turn. The user sends the next message meanwhile; it
    // waits in Eve for its own agent turn.
    await ui.act(async () => {
      session.push(event("turn.started", { turnId: "t2" }));
      session.push(received(said(first!, "Make it taller")));
    });
    await ui.act(() => ui.runner().sendNow({ id: "second", text: "Now the visor" }));
    const [, second] = turns.startedIn(thread);
    assert.ok(second);
    assert.equal(eve.created.length, 1, "it went to the same session");
    await ui.act(async () => {
      // A steer later in that agent turn names the running CatKit turn, but joins this one.
      session.push(received(said(second!, "And darker")));
      session.push(event("turn.settled", { turnId: "t2", outcome: "completed" }));
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(turns.outcomes.has(second!), false, "the queued turn is still to run");
    assert.deepEqual(
      saved.filter((entry) => entry.text !== "Build the helm").map((entry) => entry.turnId),
      [first, first],
      "the steers show under the first turn's card",
    );

    // The queued message's own agent turn closes its record.
    await ui.act(async () => {
      session.push(event("turn.started", { turnId: "t3" }));
      session.push(received(said(second!, "Now the visor")));
      session.push(event("turn.settled", { turnId: "t3", outcome: "completed" }));
    });
    await until(() => turns.outcomes.get(second!) === "completed", "the second turn to close");
  } finally {
    await ui.close();
  }
});

test("Stop clicked while Eve creates the turn's session still cancels the turn", async () => {
  const eve = fakeEve();
  const turns = fakeTurns();
  const pack = samplePack(0, "ready");
  const thread = (pack.threads![0]!.id = crypto.randomUUID());
  // Eve is slow to create the session; the chat already shows the turn running.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const slow = {
    ...eve,
    fetch: async (input: string | URL, init: RequestInit = {}) => {
      const create =
        (init.method ?? "GET") === "POST" && new URL(String(input)).pathname === "/eve/v1/session";
      if (create) await held;
      return eve.fetch(input, init);
    },
  };
  const ui = await mountRunners(slow, { pack: () => pack, ...turns.catkit }, thread);
  const runner = () => ui.runner() as unknown as { stop(): void; agent: { status: string } };
  try {
    let sent: Promise<void> | undefined;
    await ui.act(async () => {
      sent = ui.runner().sendNow({ id: "first", text: "Build the helm" });
    });
    await until(() => runner().agent.status === "streaming", "the send to start");
    // The user clicks Stop before Eve answers.
    await ui.act(async () => runner().stop());
    await ui.act(async () => {
      release();
      await sent;
    });
    await until(
      () => eve.cancelled.includes("wrun_test1"),
      "the new session's turn to be cancelled",
    );
    const [first] = turns.startedIn(thread);
    await ui.act(async () => {
      eve.created[0]!.push(event("turn.started", { turnId: "t1" }));
      eve.created[0]!.push(event("turn.settled", { turnId: "t1", outcome: "cancelled" }));
    });
    await until(() => turns.outcomes.get(first!) === "cancelled", "the turn to close cancelled");
  } finally {
    await ui.close();
  }
});

test("a save the pack lock turns away is tried again, and only a busy pack's", async () => {
  const { retryWhenBusy } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as {
    retryWhenBusy: <T>(write: () => Promise<T>, delays?: readonly number[]) => Promise<T>;
  };
  const busy = new Error("Error invoking remote method 'x': Error: Pack is busy. Retry after…");
  const failing = (failures: number, error = busy) => {
    let calls = 0;
    return {
      write: async () => {
        calls += 1;
        if (calls <= failures) throw error;
        return "saved";
      },
      calls: () => calls,
    };
  };
  const twice = failing(2);
  assert.equal(await retryWhenBusy(twice.write, [1, 1, 1]), "saved");
  assert.equal(twice.calls(), 3);
  const always = failing(Infinity);
  await assert.rejects(retryWhenBusy(always.write, [1, 1, 1]), /Pack is busy/);
  assert.equal(always.calls(), 4, "three retries, then the error shows");
  const other = failing(1, new Error("This conversation was removed."));
  await assert.rejects(retryWhenBusy(other.write, [1, 1, 1]), /removed/);
  assert.equal(other.calls(), 1, "other failures aren't retried");
});

test("chat saves wait out a busy pack in order, without an error", async () => {
  const eve = fakeEve();
  const pack = samplePack(0, "ready");
  const thread = (pack.threads![0]!.id = crypto.randomUUID());
  const saved: string[] = [];
  let refusals = 1;
  const ui = await mountRunners(
    eve,
    {
      pack: () => pack,
      appendThreadChat: async (_pack: string, _thread: string, entry: { text: string }) => {
        if (refusals-- > 0) throw new Error("Pack is busy. Retry after the other edit finishes.");
        saved.push(entry.text);
        return pack;
      },
      ...fakeTurns().catkit,
    },
    thread,
  );
  const runner = () => ui.runner() as unknown as { error: string | null };
  try {
    await ui.act(() => ui.runner().sendNow({ id: "first", text: "Build the helm" }));
    await until(() => eve.created.length === 1, "the session");
    await ui.act(async () => {
      eve.created[0]!.push(received("Build the helm"));
      eve.created[0]!.push(received("And the visor"));
    });
    await until(() => saved.length === 2, "both messages saved");
    assert.deepEqual(saved, ["Build the helm", "And the visor"]);
    assert.equal(runner().error, null);
  } finally {
    await ui.close();
  }
});

test("reopening a conversation saves only the messages its thread doesn't have yet", async () => {
  const eve = fakeEve();
  const pack = samplePack(0, "ready");
  const thread = pack.threads![0]!;
  thread.id = crypto.randomUUID();
  const saved: ChatEntry[] = [];
  const catkit = {
    pack: () => pack,
    setThreadSession: async (_pack: string, _thread: string, id: string | null) => {
      thread.sessionId = id;
      return pack;
    },
    appendThreadChat: async (_pack: string, _thread: string, entry: ChatEntry) => {
      saved.push(entry);
      return pack;
    },
    ...fakeTurns().catkit,
  };
  let ui = await mountRunners(eve, catkit, thread.id);
  try {
    await ui.act(() => ui.runner().sendNow({ id: "first", text: "Build the helm" }));
    await until(() => eve.created.length === 1, "the session");
    const session = eve.created[0]!;
    await ui.act(async () => {
      session.push(event("turn.started", { turnId: "t1" }));
      session.push(received("Build the helm"));
      session.push(event("content.delta", { partId: "p1", kind: "text", delta: "Helm done." }));
      session.push(event("content.completed", { partId: "p1", kind: "text", value: "Helm done." }));
      session.push(event("turn.settled", { turnId: "t1", outcome: "completed" }));
    });
    await until(() => saved.length === 2, "the first turn's messages saved");
    await ui.close();
    // CatKit closes the conversation; a steer Eve held streams in meanwhile.
    thread.chat = [...saved];
    saved.length = 0;
    session.push(event("turn.started", { turnId: "t2" }));
    session.push(received("And the visor"));
    session.push(event("turn.settled", { turnId: "t2", outcome: "completed" }));
    server.moduleGraph.invalidateAll();
    ui = await mountRunners(eve, catkit, thread.id);
    await until(() => saved.length >= 1, "the new message saved");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(
      saved.map((entry) => entry.text),
      ["And the visor"],
      "the replayed messages the thread has aren't saved again",
    );
  } finally {
    await ui.close();
  }
});

test("a queued message that went out shows as sending, with no Steer, Edit or Stash", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { MessageQueuePanel } = (await server.ssrLoadModule(
    "/src/renderer/message-queue-panel.tsx",
  )) as { MessageQueuePanel: (props: Record<string, unknown>) => null };
  const html = renderToStaticMarkup(
    createElement(MessageQueuePanel, {
      queue: {
        queued: [
          { id: "sent", text: "Now the boots", sending: true },
          { id: "next", text: "And the gauntlets" },
        ],
        stash: [],
        held: false,
      },
      dispatch: () => {},
      status: "Sending…",
      canResume: false,
      onResume: () => {},
      canSteer: true,
      steeringId: null,
      onSteer: () => {},
      steerShortcut: "Ctrl+Enter",
      editingId: null,
      onEditingChange: () => {},
    }),
  );
  const rows = new JSDOM(html).window.document.querySelectorAll("[data-queue-row]");
  const disabled = (row: Element) =>
    [...row.querySelectorAll("button:disabled")].map((button) => button.getAttribute("aria-label"));
  assert.match(rows[0]!.textContent!, /Sending…/);
  assert.deepEqual(disabled(rows[0]!), ["Edit message", "Stash message", "Steer"]);
  assert.doesNotMatch(rows[1]!.textContent!, /Sending…/);
  assert.deepEqual(disabled(rows[1]!), []);
});

test("a steer of only pasted images stays dashed until the agent takes it", async () => {
  const eve = fakeEve();
  const pack = samplePack(0, "ready");
  const thread = (pack.threads![0]!.id = crypto.randomUUID());
  const ui = await mountRunners(eve, { pack: () => pack, ...fakeTurns().catkit }, thread);
  type Steering = {
    steer(item: { id: string; text: string; images: string[] }): Promise<void>;
    steered: Array<{ id: string }>;
  };
  const runner = () => ui.runner() as unknown as Steering;
  try {
    await ui.act(() => ui.runner().sendNow({ id: "first", text: "Build the helm" }));
    await until(() => eve.created.length === 1, "the session");
    const session = eve.created[0]!;
    await ui.act(async () => {
      session.push(event("turn.started", { turnId: "t1" }));
      session.push(received("Build the helm"));
    });
    await ui.act(() => runner().steer({ id: "look", text: "", images: ["chat-images/visor.png"] }));
    assert.deepEqual(
      runner().steered.map((entry) => entry.id),
      ["look"],
    );
    // Another message isn't this one.
    await ui.act(async () => session.push(received("Make it taller")));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(runner().steered.length, 1, "still waiting for the agent");
    await ui.act(async () => session.push(received("[Pasted image 1](chat-images/visor.png)")));
    await until(() => runner().steered.length === 0, "the steer to be taken");
  } finally {
    await ui.close();
  }
});

test("a turn cut off by a restart closes as interrupted unless its agent turn is seen ending", async () => {
  const eve = fakeEve();
  // CatKit closed just after sending: the session's stream ends with an earlier turn.
  const open = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", startedAt: "" };
  const session = eve.session("wrun_cut");
  session.push(event("turn.started", { turnId: "t0" }));
  session.push(received(said(crypto.randomUUID(), "Earlier")));
  session.push(event("turn.settled", { turnId: "t0", outcome: "completed" }));
  const turns = fakeTurns(open);
  // The cut-off turn had saved a revision; it still asks for no follow-up.
  const pack = samplePack(1, "in-progress", open.id);
  pack.threads![0]!.sessionId = "wrun_cut";
  const thread = (pack.threads![0]!.id = crypto.randomUUID());
  const ui = await mountRunners(eve, { pack: () => pack, ...turns.catkit }, thread);
  try {
    await until(() => turns.outcomes.has(open.id), "the cut-off turn to close", 5000);
    assert.equal(turns.outcomes.get(open.id), "interrupted");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(eve.created.length, 0, "no follow-up for an interrupted turn");
  } finally {
    await ui.close();
  }
});

/** The window's `catkit` bridge over one pack, saving the thread's session as the main process does. */
function bridge(pack: Pack, turns = fakeTurns().catkit) {
  const thread = pack.threads![0]!;
  return {
    eveOrigin: origin,
    eveRelayOrigins: [origin],
    eveToken: async () => "token",
    getPackText: async () => JSON.stringify(pack),
    listPacks: async () => [],
    readAsset: async () => "data:image/png;base64,",
    setThreadSession: async (_pack: string, _thread: string, id: string | null) => {
      thread.sessionId = id;
      return pack;
    },
    appendThreadChat: async () => pack,
    recordThreadUsage: async () => pack,
    recordThreadImageCost: async () => pack,
    recordThreadCallUsage: async () => pack,
    ...turns,
  };
}

/**
 * Runners for a conversation that was working when CatKit (or its renderer) last
 * closed, whose session already holds `history`, each event `ago` ms old.
 */
async function relaunch(
  eve: ReturnType<typeof fakeEve>,
  history: Array<{ type: string; ago: number; data?: Record<string, unknown> }>,
  turns = fakeTurns(),
) {
  const pack = samplePack(0, "ready");
  const thread = pack.threads![0]!;
  thread.sessionId = "wrun_restored";
  thread.chat = [
    { id: "u1", role: "user", text: "Build the helm", createdAt: "2026-11-10T09:00:00.000Z" },
  ] as typeof thread.chat;
  Object.assign(dom.window, { fetch: eve.fetch, catkit: bridge(pack, turns.catkit) });
  globalThis.fetch = eve.fetch as typeof fetch;
  const session = eve.session("wrun_restored");
  for (const item of history)
    session.push(event(item.type, item.data ?? {}, new Date(Date.now() - item.ago)));
  dom.window.localStorage.setItem(
    "catkit.running-conversations",
    JSON.stringify([{ packId, threadId }]),
  );
  dom.window.localStorage.removeItem(`catkit.automaticContinuations.${packId}.${threadId}`);
  // A new launch: the registry reads what the last one saved.
  server.moduleGraph.invalidateAll();
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  await act(async () => {
    reactRoot.render(
      createElement(ConversationRunners, {
        eveReady: true,
        providers: { blender: true },
        // The 45 s quiet period is 40 ms here.
        restartQuietMs: 40,
      }),
    );
  });
  return {
    pack,
    thread,
    session,
    act,
    async close() {
      await act(async () => reactRoot.unmount());
      dom.window.localStorage.clear();
    },
  };
}

/** A turn cut off inside a model build that never got a result. */
const cutOff = (ago: number) => [
  { type: "turn.started", ago, data: { turnId: "t0" } },
  {
    type: "call.requested",
    ago,
    data: {
      callId: "c1",
      owner: { runId: "run_0" },
      capability: { kind: "tool", name: "blender_create_model" },
      input: {},
    },
  },
];

test("a run Eve's restart left silent is cancelled, released and continued once", async () => {
  const eve = fakeEve();
  // Eve has just started; the run's last event is from before. No turn record is open,
  // as for a turn begun before CatKit recorded turns.
  const turns = fakeTurns();
  const run = await relaunch(eve, cutOff(60_000), turns);
  try {
    await until(() => eve.cancelled.includes("wrun_restored"), "the cancel", 3000);
    await until(() => eve.created.length === 1, "the restart continuation", 3000);
    const body = JSON.stringify(eve.created[0]!.bodies[0]);
    // The continuation's work belongs to a turn of its own.
    assert.equal(turns.started.length, 1);
    assert.match(body, new RegExp(turns.started[0]!.id));
    assert.match(body, /Automatic continuation from CatKit after a restart/);
    assert.match(body, /blender_create_model/);
    assert.match(body, /2026-11-10T09:00:00\.000Z/);
    assert.equal(run.thread.sessionId, eve.created[0]!.id, "the old session was released");
    const history = JSON.parse(
      dom.window.localStorage.getItem(`catkit.automaticContinuations.${packId}.${threadId}`)!,
    );
    assert.equal(history.length, 1);
    // The new session answers at once; nothing else is sent on top of it.
    await run.act(async () => {
      eve.created[0]!.push(event("turn.started", { turnId: "t1" }));
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(eve.created.length, 1);
    assert.deepEqual(eve.cancelled, ["wrun_restored"]);
  } finally {
    await run.close();
  }
});

test("a restart continuation carries on the turn it cut off, which ends with it", async () => {
  const eve = fakeEve();
  const open = {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    startedAt: "2026-11-10T09:00:00.000Z",
  };
  const turns = fakeTurns(open);
  const run = await relaunch(eve, cutOff(60_000), turns);
  try {
    await until(() => eve.created.length === 1, "the restart continuation", 3000);
    // Its message names the cut-off turn, so its changes and usage are that turn's.
    assert.match(JSON.stringify(eve.created[0]!.bodies[0]), new RegExp(open.id));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(turns.outcomes.has(open.id), false, "the turn stays open while it carries on");
    await run.act(async () => {
      const next = eve.created[0]!;
      next.push(event("turn.started", { turnId: "t1" }));
      next.push(received(said(open.id)));
      next.push(event("turn.settled", { turnId: "t1", outcome: "completed" }));
    });
    await until(() => turns.outcomes.has(open.id), "the turn to close", 3000);
    assert.equal(turns.outcomes.get(open.id), "completed");
    assert.deepEqual(turns.started, [], "no other turn started");
  } finally {
    await run.close();
  }
});

/** A turn a restart cut off, left open for the relaunch to carry on. */
const cutTurn = () => ({
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  startedAt: "2026-11-10T09:00:00.000Z",
});

/** The relaunched conversation's runner, shown first when `shown`. */
async function relaunchedRunner(shown: boolean) {
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: { show(pack: string, thread: string): () => void; api(key: string): unknown };
    conversationKey(pack: string, thread: string): string;
  };
  if (shown) conversations.show(packId, threadId);
  return () => conversations.api(conversationKey(packId, threadId)) as { stop(): void } | null;
}

for (const shown of [true, false])
  test(`a restart continuation whose session resets closes its turn as failed${shown ? "" : " in the background"}`, async () => {
    const eve = fakeEve();
    const open = cutTurn();
    const turns = fakeTurns(open);
    const run = await relaunch(eve, cutOff(60_000), turns);
    await relaunchedRunner(shown);
    try {
      await until(() => eve.created.length === 1, "the restart continuation", 3000);
      const next = eve.created[0]!;
      await run.act(async () => {
        next.push(event("turn.started", { turnId: "t1" }));
        next.push(received(said(open.id)));
        // A failed session cancels its turn, then ends with the error.
        next.push(event("turn.settled", { turnId: "t1", outcome: "cancelled" }));
        next.push(
          event("session.ended", {
            outcome: "failed",
            error: { code: "SESSION_FAILED", message: "Eve crashed" },
          }),
        );
      });
      await until(() => turns.outcomes.has(open.id), "the turn to close", 3000);
      assert.equal(turns.outcomes.get(open.id), "failed");
    } finally {
      await run.close();
    }
  });

/** Holds the relaunched window's pack reads, such as the continuation's, until released. */
function holdPackReads() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const catkit = (dom.window as unknown as { catkit: { getPackText(): Promise<string> } }).catkit;
  const read = catkit.getPackText;
  const held = { reads: 0, release };
  catkit.getPackText = async () => {
    held.reads += 1;
    await gate;
    return read();
  };
  return held;
}

/** Longer than the short wait that closes a restored turn as interrupted. */
const pastGraceMs = 1800;

test("a restart continuation slow to prepare keeps its turn open until the agent's ends", async () => {
  const eve = fakeEve();
  const open = cutTurn();
  const turns = fakeTurns(open);
  const run = await relaunch(eve, cutOff(60_000), turns);
  const reads = holdPackReads();
  try {
    await until(() => reads.reads > 0, "the continuation's pack read", 3000);
    await new Promise((resolve) => setTimeout(resolve, pastGraceMs));
    assert.equal(turns.outcomes.has(open.id), false, "the turn stays open while it is prepared");
    reads.release();
    await until(() => eve.created.length === 1, "the restart continuation", 3000);
    await run.act(async () => {
      const next = eve.created[0]!;
      next.push(event("turn.started", { turnId: "t1" }));
      next.push(received(said(open.id)));
      next.push(event("turn.settled", { turnId: "t1", outcome: "completed" }));
    });
    await until(() => turns.outcomes.has(open.id), "the turn to close", 3000);
    assert.equal(turns.outcomes.get(open.id), "completed");
  } finally {
    reads.release();
    await run.close();
  }
});

test("a restart continuation Eve doesn't accept closes its turn as interrupted, once", async () => {
  const eve = fakeEve();
  const reach = eve.fetch;
  eve.fetch = async (input, init = {}) =>
    (init.method ?? "GET") === "POST" && new URL(String(input)).pathname === "/eve/v1/session"
      ? new Response("Eve is down", { status: 500 })
      : reach(input, init);
  const open = cutTurn();
  const turns = fakeTurns(open);
  const ends: string[] = [];
  const endTurn = turns.catkit.endTurn;
  turns.catkit.endTurn = async (pack, thread, id, outcome) => {
    ends.push(`${id} ${outcome}`);
    return endTurn(pack, thread, id, outcome);
  };
  const run = await relaunch(eve, cutOff(60_000), turns);
  const reads = holdPackReads();
  try {
    await until(() => reads.reads > 0, "the continuation's pack read", 3000);
    await new Promise((resolve) => setTimeout(resolve, pastGraceMs));
    reads.release();
    await until(() => turns.outcomes.has(open.id), "the turn to close", 3000);
    await new Promise((resolve) => setTimeout(resolve, pastGraceMs));
    assert.deepEqual(ends, [`${open.id} interrupted`]);
  } finally {
    reads.release();
    await run.close();
  }
});

test("Stop while a restart continuation is prepared sends nothing and cancels its turn", async () => {
  const eve = fakeEve();
  const open = cutTurn();
  const turns = fakeTurns(open);
  const run = await relaunch(eve, cutOff(60_000), turns);
  const runner = await relaunchedRunner(true);
  const reads = holdPackReads();
  try {
    await until(() => reads.reads > 0, "the continuation's pack read", 3000);
    await until(() => runner() !== null, "the runner", 3000);
    await run.act(async () => runner()!.stop());
    await run.act(async () => reads.release());
    await until(() => turns.outcomes.has(open.id), "the turn to close", 3000);
    assert.equal(turns.outcomes.get(open.id), "cancelled");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(eve.created.length, 0, "nothing was sent");
  } finally {
    reads.release();
    await run.close();
  }
});

test("after a renderer reload, a run silent inside a long job in a running Eve is left alone", async () => {
  const eve = fakeEve();
  // Eve kept running through the reload: it started before the run's events.
  eve.state.startedAt = Date.now() - 600_000;
  const run = await relaunch(eve, cutOff(60_000));
  try {
    await until(() => run.session.readers === 1, "the stream");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(eve.cancelled, []);
    assert.equal(eve.created.length, 0);
    assert.equal(run.thread.sessionId, "wrun_restored");
  } finally {
    await run.close();
  }
});

test("a restored run that sends an event after Eve's restart is left running", async () => {
  const eve = fakeEve();
  const run = await relaunch(eve, cutOff(60_000));
  try {
    await until(() => run.session.readers === 1, "the stream");
    // Eve picked the run up: it sends its first step almost at once, then works silently.
    await run.act(async () => {
      run.session.push(event("model.requested", { runId: "run_1", owner: { turnId: "t0" } }));
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(eve.cancelled, []);
    assert.equal(eve.created.length, 0);
    assert.equal(run.thread.sessionId, "wrun_restored");
  } finally {
    await run.close();
  }
});

test("silence while the stream is down doesn't count; once it is back, the watch goes on", async () => {
  const eve = fakeEve();
  const run = await relaunch(eve, cutOff(60_000));
  try {
    await until(() => run.session.readers === 1, "the stream");
    eve.streamsDown();
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.deepEqual(eve.cancelled, [], "a run CatKit can't hear is never cancelled");
    eve.streamsUp();
    await until(() => eve.cancelled.includes("wrun_restored"), "the cancel once connected", 3000);
  } finally {
    eve.streamsUp();
    await run.close();
  }
});

test("a cancel Eve doesn't answer is tried again on a later check", async () => {
  const eve = fakeEve();
  const answered = eve.fetch;
  let refused = 0;
  const flaky = async (input: string | URL, init: RequestInit = {}) => {
    if (String(input).endsWith("/cancel") && refused < 2) {
      refused += 1;
      return new Response("busy", { status: 503 });
    }
    return answered(input, init);
  };
  Object.assign(eve, { fetch: flaky });
  const run = await relaunch(eve, cutOff(60_000));
  try {
    await until(() => eve.cancelled.includes("wrun_restored"), "the third cancel", 3000);
    assert.equal(refused, 2);
    await until(() => eve.created.length === 1, "one continuation", 3000);
  } finally {
    await run.close();
  }
});

test("a session Eve reports completed while the chat still works settles the chat", async () => {
  const eve = fakeEve();
  eve.state.status = () => "completed";
  // A handoff cut the turn short: its end never reached the stream.
  const run = await relaunch(eve, [{ type: "turn.started", ago: 1_000, data: { turnId: "t0" } }]);
  try {
    const { conversations, conversationKey } = (await server.ssrLoadModule(
      "/src/renderer/conversations.ts",
    )) as {
      conversations: ReturnType<
        typeof import("../src/renderer/conversation-registry.ts").createRegistry
      >;
      conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
    };
    type Runner = { agent: { status: string; error: string | null } };
    const runner = () => conversations.api(conversationKey(packId, threadId)) as Runner | null;
    const hide = conversations.show(packId, threadId);
    try {
      await until(() => runner()?.agent.status === "ready", "the chat to settle", 3000);
      assert.match(runner()!.agent.error ?? "", /ended without reporting how this turn finished/);
      assert.equal(run.thread.sessionId, null, "the next message starts a fresh session");
      assert.deepEqual(eve.cancelled, []);
    } finally {
      await run.act(async () => hide());
    }
  } finally {
    await run.close();
  }
});

test("a queued message stays queued until Eve reports receiving it", async () => {
  const eve = fakeEve();
  const pack = samplePack(0, "ready");
  Object.assign(dom.window, { fetch: eve.fetch, catkit: bridge(pack) });
  globalThis.fetch = eve.fetch as typeof fetch;
  server.moduleGraph.invalidateAll();
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: ReturnType<
      typeof import("../src/renderer/conversation-registry.ts").createRegistry
    >;
    conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
  };
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  type Runner = {
    sendNow(item: { id: string; text: string }): Promise<void>;
    dispatchQueue(action: { type: "add"; item: { id: string; text: string } }): void;
    queue: { queued: Array<{ id: string; sending?: boolean }> };
  };
  const key = conversationKey(packId, threadId);
  const runner = () => conversations.api(key) as Runner;
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  const hide = conversations.show(packId, threadId);
  try {
    await act(async () => {
      reactRoot.render(
        createElement(ConversationRunners, { eveReady: true, providers: { blender: true } }),
      );
    });
    await until(() => conversations.api(key) !== null, "the runner");
    await act(() => runner().sendNow({ id: "first", text: "Build the helm" }));
    await until(() => eve.created.length === 1, "the first session");
    const first = eve.created[0]!;
    await act(async () => {
      first.push(event("turn.started", { turnId: "t1" }));
      runner().dispatchQueue({ type: "add", item: { id: "q1", text: "Now the boots" } });
    });
    await act(async () => {
      first.push(event("turn.settled", { turnId: "t1", outcome: "completed" }));
    });
    // The queued message goes out, naming itself, and stays queued, marked as sending.
    await until(() => eve.created.length === 2, "the queued message");
    const sent = eve.created[1]!.bodies[0] as { message: Array<{ text: string }> };
    assert.match(sent.message[0]!.text, /"queuedId":"q1"/);
    assert.deepEqual(
      runner().queue.queued.map((item) => [item.id, item.sending]),
      [["q1", true]],
    );
    const saved = JSON.parse(
      dom.window.localStorage.getItem(`catkit.messageQueue.${packId}.${threadId}`)!,
    );
    assert.equal(saved.queued[0].sending, true, "saved while sending, so a crash keeps it");
    // Eve receives it: now it leaves the queue.
    await act(async () => {
      eve.created[1]!.push(received(sent.message[0]!.text));
    });
    await until(() => runner().queue.queued.length === 0, "the queue to empty");
    assert.equal(
      dom.window.localStorage.getItem(`catkit.messageQueue.${packId}.${threadId}`),
      null,
    );
  } finally {
    await act(async () => hide());
    await act(async () => reactRoot.unmount());
    dom.window.localStorage.clear();
  }
});

test("paid pre-approval is kept for a conversation across a reload", async () => {
  const eve = fakeEve();
  const pack = samplePack(0, "ready");
  Object.assign(dom.window, { fetch: eve.fetch, catkit: bridge(pack) });
  globalThis.fetch = eve.fetch as typeof fetch;
  server.moduleGraph.invalidateAll();
  dom.window.localStorage.setItem(`catkit.paidPreApproval.${packId}.${threadId}`, "true");
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: ReturnType<
      typeof import("../src/renderer/conversation-registry.ts").createRegistry
    >;
    conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
  };
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  type Runner = {
    sendNow(item: { id: string; text: string }): Promise<void>;
    paidPreApproved: boolean;
  };
  const key = conversationKey(packId, threadId);
  const runner = () => conversations.api(key) as Runner;
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  const hide = conversations.show(packId, threadId);
  try {
    await act(async () => {
      reactRoot.render(
        createElement(ConversationRunners, { eveReady: true, providers: { blender: true } }),
      );
    });
    await until(() => conversations.api(key) !== null, "the runner");
    assert.equal(runner().paidPreApproved, true);
    await act(() => runner().sendNow({ id: "first", text: "Draw the dragon" }));
    await until(() => eve.created.length === 1, "the session");
    const sent = eve.created[0]!.bodies[0] as { message: Array<{ text: string }> };
    assert.match(sent.message[0]!.text, /"paidGenerations":"pre-approved"/);
  } finally {
    await act(async () => hide());
    await act(async () => reactRoot.unmount());
    dom.window.localStorage.clear();
  }
});

test("a queued message leaves on a turn Eve ended, and stays as maybe sent after a reset", async () => {
  const eve = fakeEve();
  // The third session is gone from Eve: the status check resets it under its message.
  eve.state.status = (id) => (id === "wrun_test3" ? "missing" : "running");
  const pack = samplePack(0, "ready");
  Object.assign(dom.window, { fetch: eve.fetch, catkit: bridge(pack) });
  globalThis.fetch = eve.fetch as typeof fetch;
  server.moduleGraph.invalidateAll();
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { conversations, conversationKey } = (await server.ssrLoadModule(
    "/src/renderer/conversations.ts",
  )) as {
    conversations: ReturnType<
      typeof import("../src/renderer/conversation-registry.ts").createRegistry
    >;
    conversationKey: typeof import("../src/renderer/conversation-registry.ts").conversationKey;
  };
  const { ConversationRunners } = (await server.ssrLoadModule(
    "/src/renderer/conversation-runner.tsx",
  )) as { ConversationRunners: (props: Record<string, unknown>) => null };
  type Runner = {
    sendNow(item: { id: string; text: string }): Promise<void>;
    dispatchQueue(action: { type: "add"; item: { id: string; text: string } }): void;
    queue: { queued: Array<{ id: string; sending?: boolean; maybeSent?: boolean }> };
    drain: { kind: string; reason?: string };
    resumeQueue(): void;
  };
  const key = conversationKey(packId, threadId);
  const runner = () => conversations.api(key) as Runner;
  const reactRoot = createRoot(dom.window.document.getElementById("root")!);
  const hide = conversations.show(packId, threadId);
  try {
    await act(async () => {
      reactRoot.render(
        createElement(ConversationRunners, {
          eveReady: true,
          providers: { blender: true },
          restartQuietMs: 40,
        }),
      );
    });
    await until(() => conversations.api(key) !== null, "the runner");
    await act(() => runner().sendNow({ id: "first", text: "Build the helm" }));
    await until(() => eve.created.length === 1, "the first session");
    await act(async () => {
      eve.created[0]!.push(event("turn.started", { turnId: "t1" }));
      runner().dispatchQueue({ type: "add", item: { id: "q1", text: "Now the boots" } });
    });
    await act(async () => {
      eve.created[0]!.push(event("turn.settled", { turnId: "t1", outcome: "completed" }));
    });
    await until(() => eve.created.length === 2, "q1 sent");
    // q1's turn ends without an echo of it: Eve handled it all the same.
    await act(async () => {
      eve.created[1]!.push(event("turn.started", { turnId: "t2" }));
      runner().dispatchQueue({ type: "add", item: { id: "q2", text: "And the gauntlets" } });
    });
    await act(async () => {
      eve.created[1]!.push(event("turn.settled", { turnId: "t2", outcome: "completed" }));
    });
    await until(() => eve.created.length === 3, "q2 sent");
    await until(() => !runner().queue.queued.some((item) => item.id === "q1"), "q1 to leave");
    // q2's session is reset before any turn ends: it stays, held, as maybe sent.
    await until(() => runner().queue.queued[0]?.maybeSent === true, "q2 marked maybe sent", 3000);
    assert.deepEqual(
      runner().queue.queued.map((item) => [item.id, Boolean(item.sending)]),
      [["q2", false]],
    );
    assert.deepEqual(runner().drain, { kind: "wait", reason: "maybe-sent" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(eve.created.length, 3, "never sent again by itself");
    // The user presses Resume: it goes out again, in a fresh session.
    await act(async () => runner().resumeQueue());
    await until(() => eve.created.length === 4, "q2 sent again after Resume");
    assert.match(JSON.stringify(eve.created[3]!.bodies[0]), /And the gauntlets/);
  } finally {
    await act(async () => hide());
    await act(async () => reactRoot.unmount());
    dom.window.localStorage.clear();
  }
});
