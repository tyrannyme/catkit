// Uses the real chat panel and NDJSON reader, with no provider calls or disk writes.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatPanel } from "../src/renderer/chat-panel.tsx";
import type { Pack } from "../src/shared/pack.ts";
import { visibleChatText } from "../src/shared/chat-message.ts";
import type { StreamEvent } from "../src/shared/eve-stream.ts";
import "../src/renderer/index.css";
import "../src/renderer/chat-panel.css";

const usageMessage =
  "You've hit your usage limit. Upgrade to Pro (https://openai.com/chatgpt/pricing), or try again at Oct 1st, 2026 9:00 AM.";
const blenderMessage =
  "Blender did not respond on 127.0.0.1:9876 after 120 s. Nothing was saved; v4 is unchanged.";
const pack: Pack = {
  schemaVersion: 1,
  id: "error-simulation",
  name: "Usage limit simulation",
  sample: true,
  createdAt: "",
  updatedAt: "",
  styleNotes: "",
  references: [],
  models: [],
  scenes: [
    {
      id: "scene",
      name: "Demo",
      objects: [],
      background: "cream",
      ground: "plain",
      lighting: "studio",
      camera: [6, 4, 8],
    },
  ],
  captures: [],
  threads: [
    {
      id: "pack",
      title: "New chat",
      scope: { kind: "pack" },
      createdAt: "",
      updatedAt: "",
      sessionId: null,
      chat: [
        { id: "saved", role: "assistant", text: "Your saved chat stays here.", createdAt: "" },
      ],
    },
  ],
};
let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
// Eve stream lines: each holds the events one state change produced.
const lines: string[] = [];
let posts = 0;
let scenario = "usage";
const encoder = new TextEncoder();
function emit(...facts: StreamEvent[]) {
  const line = `${JSON.stringify({ at: new Date().toISOString(), facts })}\n`;
  lines.push(line);
  controller?.enqueue(encoder.encode(line));
}
const turnId = () => `turn_${turns}`;
let turns = 0;
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = String(input);
  if (!url.startsWith("http://catkit-simulation")) return realFetch(input, init);
  if (url.includes("/status")) return Response.json({ status: "running" });
  if (url.endsWith("/cancel")) {
    emit({ type: "turn.settled", data: { turnId: turnId(), outcome: "cancelled" } });
    return Response.json({});
  }
  if (url.includes("/stream")) {
    const start = Number(new URL(url).searchParams.get("startIndex") ?? 0);
    return new Response(
      new ReadableStream({
        start(next) {
          controller = next;
          for (const line of lines.slice(start)) next.enqueue(encoder.encode(line));
          init?.signal?.addEventListener("abort", () => next.close(), { once: true });
        },
      }),
    );
  }
  posts += 1;
  if (scenario === "network") throw new TypeError("Failed to fetch");
  if (scenario === "http")
    return Response.json(
      { error: { type: "usage_limit_reached", message: usageMessage } },
      { status: 429 },
    );
  const body = JSON.parse(String(init?.body));
  turns += 1;
  emit(
    { type: "turn.started", data: { turnId: turnId(), follows: null, cause: { deliveryId: "d" } } },
    {
      type: "delivery.consumed",
      data: {
        deliveryId: `d${turns}`,
        turnId: turnId(),
        parts: [{ kind: "text", text: visibleChatText(body.message[0].text) }],
      },
    },
  );
  setTimeout(() => {
    if (scenario === "success") {
      emit(
        {
          type: "content.completed",
          data: {
            partId: `part_${turns}`,
            kind: "text",
            phase: "reply",
            value: "The next message worked.",
          },
        },
        { type: "turn.settled", data: { turnId: turnId(), outcome: "completed" } },
      );
    } else {
      if (scenario === "usage-with-revision") {
        pack.models.push({
          id: "unfinished",
          name: "Unfinished model",
          brief: "Fixture for automatic follow-up suppression",
          tags: [],
          status: "in-progress",
          references: [],
          selectedRevisionId: null,
          revisions: [
            { id: "revision", path: "fixture.glb", source: "blender", note: "", createdAt: "" },
          ],
        });
      }
      // A failed model run fails its turn; a failed session cancels the turn and ends.
      const error = {
        code: "MODEL_CALL_FAILED",
        message:
          scenario === "generic"
            ? "The model did not return a response."
            : scenario === "blender"
              ? blenderMessage
              : usageMessage,
      };
      if (scenario === "terminal")
        emit(
          { type: "turn.settled", data: { turnId: turnId(), outcome: "cancelled" } },
          { type: "session.ended", data: { outcome: "failed", error } },
        );
      else emit({ type: "turn.settled", data: { turnId: turnId(), outcome: "failed", error } });
    }
  }, 100);
  return Response.json({ sessionId: "wrun_simulation" });
};
Object.assign(window, {
  catkit: {
    eveOrigin: "http://catkit-simulation",
    eveRelayOrigins: ["http://catkit-simulation"],
    async eveToken() {
      return "simulation-only";
    },
    async getPackText() {
      return JSON.stringify(pack);
    },
    async setThreadSession(_packId, threadId, sessionId) {
      pack.threads!.find((thread) => thread.id === threadId)!.sessionId = sessionId;
    },
    async appendThreadChat(_packId, threadId, entry) {
      pack.threads!.find((thread) => thread.id === threadId)!.chat.push(entry);
    },
    async recordThreadUsage() {
      return pack.threads![0]!;
    },
  } satisfies Partial<typeof window.catkit>,
  chatSimulation: {
    scenario(value: string) {
      scenario = value;
    },
    disconnect() {
      controller?.error(new TypeError("Simulated stream disconnect"));
      controller = undefined;
    },
    get posts() {
      return posts;
    },
  },
});
function Fixture() {
  const [, refresh] = useState(0);
  return (
    <div style={{ width: 380, height: "100vh", margin: "0 auto" }}>
      <ChatPanel
        pack={pack}
        selectedModel={undefined}
        selectedScene={pack.scenes[0]!}
        eveReady
        providers={(() => {
          const connected = new URLSearchParams(location.search).get("connected") !== "false";
          return {
            anthropic: connected,
            codex: connected,
            openrouter: connected,
            opencodeGo: connected,
            endpoints: [],
            tripo: connected,
            blender: false,
          };
        })()}
        onChanged={() => refresh((value) => value + 1)}
        onFiles={() => {}}
        annotation={null}
        onAnnotationSent={() => {}}
        onOpenSettings={() => {}}
      />
    </div>
  );
}
createRoot(document.getElementById("test-root")!).render(<Fixture />);
