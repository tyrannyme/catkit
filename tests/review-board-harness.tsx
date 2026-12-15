// Renders the chat's review board from a pack's saved reviews, with no agent or provider.
// Open /tests/review-board-harness.html in a CatKit window; ?pack=<name or id> picks the
// pack, ?state=running|live|done its progress. ?output=<JSON> shows a review tool call's
// recorded output instead, projected as the chat projects its events.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ToolActivity } from "../src/renderer/tool-activity.tsx";
import type { ToolPart } from "../src/renderer/chat-activity.ts";
import { updateToolMessages } from "../src/renderer/eve-chat-state.ts";
import type { Pack } from "../src/shared/pack.ts";
import "../src/renderer/index.css";
import "../src/renderer/chat-panel.css";
import { readPack } from "../src/renderer/pack-read.ts";

const params = new URLSearchParams(location.search);
const state = params.get("state") ?? "done";

/** Each model's first saved review, as the parallel edit_model calls that produced them. */
function reviewCalls(pack: Pack): ToolPart[] {
  const reviewed = pack.models.flatMap((model) => {
    const review = model.reviews?.[0];
    return review ? [{ model, review }] : [];
  });
  // The calls start together; the quickest review took about 40 seconds.
  const start = Math.min(...reviewed.map(({ review }) => Date.parse(review.at))) - 40_000;
  return reviewed.map(({ model, review }, index) => {
    const image = (n: number) => `reviews/${model.id}/${review.revisionId}-${review.mode}-${n}.png`;
    return {
      type: "tool",
      callId: `review-${index}`,
      name: "edit_model",
      state: "done",
      modelId: model.id,
      subject: model.name,
      startedAt: new Date(start).toISOString(),
      endedAt: review.at,
      review: {
        mode: review.mode,
        verdict: review.verdict,
        defects: review.defects,
        reviewer: review.reviewer,
        revisionId: review.revisionId,
        images: [
          { path: image(1), label: "Review sheet" },
          { path: image(2), label: "Close-ups" },
        ],
      },
    };
  });
}

/** One review tool call from its recorded output, timed by the phases it reports. */
function reviewToolCall(output: {
  mode?: string;
  reviews: Array<{ modelId: string }>;
  timingMs?: Record<string, number>;
}): ToolPart {
  const ms = Object.values(output.timingMs ?? {}).reduce((sum, value) => sum + value, 0);
  const meta = (at: number) => ({ at: new Date(at).toISOString() });
  const input = { models: output.reviews.map((review) => review.modelId), mode: output.mode };
  const requested = updateToolMessages([], {
    type: "call.requested",
    meta: meta(Date.now() - ms),
    data: { callId: "review", capability: { kind: "tool", name: "review" }, input },
  });
  const finished = updateToolMessages(
    requested,
    {
      type: "call.settled",
      meta: meta(Date.now()),
      data: { callId: "review", outcome: "completed", output },
    },
    { name: "review", input },
  );
  return finished[0]!.parts[0] as ToolPart;
}

/** Results arrive in the order the saved reviews finished. */
function finishOrder(calls: ToolPart[]): string[] {
  return [...calls]
    .sort((a, b) => Date.parse(a.endedAt!) - Date.parse(b.endedAt!))
    .map((call) => call.callId);
}

function Harness({ pack, calls }: { pack: Pack; calls: ToolPart[] }) {
  const order = finishOrder(calls);
  const [finished, setFinished] = useState(
    state === "done" ? order.length : state === "running" ? Math.ceil(order.length / 3) : 0,
  );
  useEffect(() => {
    if (state !== "live" || finished >= order.length) return;
    const timer = setTimeout(() => setFinished((count) => count + 1), 900);
    return () => clearTimeout(timer);
  }, [finished, order.length]);
  const done = new Set(order.slice(0, finished));
  const tools = calls.map((call): ToolPart => {
    if (done.has(call.callId)) return call;
    const { endedAt: _ended, ...running } = call;
    return {
      ...running,
      state: "working",
      review: { mode: call.review!.mode, defects: [], images: [] },
    };
  });
  return (
    <div
      className="chat-panel"
      style={{ width: 380, padding: "12px 12px 12px 0", background: "var(--background)" }}
    >
      <ToolActivity tools={tools} pack={pack} />
    </div>
  );
}

async function main() {
  const wanted = params.get("pack") ?? "Chess Set";
  const summaries = await window.catkit.listPacks();
  const summary = summaries.find((item) => item.id === wanted || item.name === wanted);
  const root = createRoot(document.getElementById("test-root")!);
  if (!summary) {
    root.render(<p>No pack named {wanted}.</p>);
    return;
  }
  const pack = await readPack(summary.id);
  const output = params.get("output");
  const calls = output
    ? [reviewToolCall(JSON.parse(output))]
    : reviewCalls(pack).slice(0, Number(params.get("limit") ?? 12));
  root.render(<Harness pack={pack} calls={calls} />);
}

void main();
