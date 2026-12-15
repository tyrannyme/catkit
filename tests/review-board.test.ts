import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolPart } from "../src/renderer/chat-activity.ts";
import { updateToolMessages } from "../src/renderer/eve-chat-state.ts";
import {
  defaultReviewSelection,
  reviewCounts,
  reviewElapsedMs,
  reviewEntries,
  reviewerLabels,
  reviewRows,
  type ReviewEntry,
} from "../src/renderer/review-board.ts";
import type { Pack } from "../src/shared/pack.ts";

const pack = { models: [] } as unknown as Pack;

function review(
  name: string,
  state: ToolPart["state"],
  verdict?: "ready" | "revise" | "unavailable",
  extra: Partial<ToolPart> = {},
): ToolPart {
  return {
    type: "tool",
    callId: `call-${name}-${Math.random()}`,
    name: "edit_model",
    state,
    subject: name,
    modelId: name.toLowerCase().replaceAll(" ", "-"),
    review: {
      mode: "ready",
      ...(verdict ? { verdict } : {}),
      defects: verdict === "revise" ? ["Finding one", "Finding two"] : [],
      reviewer: "GPT-6.1 Sol",
      images: [],
    },
    ...extra,
  };
}

const entries = (...tools: ToolPart[]) => reviewEntries(tools, pack);
const rowNames = (rows: ReturnType<typeof reviewRows>) =>
  rows.map((row) => [row.family, row.items.map((item) => item.label)]);

const pieces = ["Pawn", "Rook", "Knight", "Bishop", "Queen", "King"];

test("chess colours become one row per family, labelled by piece", () => {
  const board = entries(
    ...["White", "Black"].flatMap((colour) =>
      pieces.map((piece) => review(`${colour} ${piece}`, "done", "ready")),
    ),
  );
  assert.deepEqual(rowNames(reviewRows(board)), [
    ["White", pieces],
    ["Black", pieces],
  ]);
});

test("multi-word families keep the last word as the item", () => {
  const board = entries(
    ...["Pastel Pink", "Pastel Blue"].flatMap((colour) =>
      ["Pawn", "Rook"].map((piece) => review(`${colour} ${piece}`, "done", "ready")),
    ),
  );
  assert.deepEqual(
    reviewRows(board).map((row) => row.family),
    ["Pastel Pink", "Pastel Blue"],
  );
});

test("dash-suffixed variants group by the suffix", () => {
  const board = entries(
    review("Chess Pawn - Neon", "done", "ready"),
    review("Chess Rook - Neon", "done", "ready"),
    review("Chess Pawn - Pink", "done", "ready"),
    review("Chess Rook - Pink", "done", "ready"),
  );
  assert.deepEqual(rowNames(reviewRows(board)), [
    ["Neon", ["Chess Pawn", "Chess Rook"]],
    ["Pink", ["Chess Pawn", "Chess Rook"]],
  ]);
});

test("variants of one shared base form a single row labelled by variant", () => {
  const board = entries(
    ...["White", "Black", "Pastel Pink", "Neon"].map((variant) =>
      review(`Chess Set - ${variant}`, "done", "ready"),
    ),
  );
  assert.deepEqual(rowNames(reviewRows(board)), [
    ["Chess Set", ["White", "Black", "Pastel Pink", "Neon"]],
  ]);
  const white = entries(...pieces.map((piece) => review(`White ${piece}`, "done", "ready")));
  assert.deepEqual(rowNames(reviewRows(white)), [["White", pieces]]);
});

test("names without shared families stay in one grid with full names", () => {
  const unrelated = entries(
    review("Oak Tree", "done", "ready"),
    review("Market Stall", "done", "ready"),
    review("Lantern", "done", "ready"),
  );
  assert.deepEqual(rowNames(reviewRows(unrelated)), [
    [null, ["Oak Tree", "Market Stall", "Lantern"]],
  ]);
  // Every name splits, but each family would hold a single model.
  const singletons = entries(
    review("Oak Tree", "done", "ready"),
    review("Pine Tree", "done", "ready"),
    review("Market Stall", "done", "ready"),
  );
  assert.equal(reviewRows(singletons)[0]!.family, null);
  // Two models of different families would make rows of one.
  const pair = entries(
    review("White Rook", "done", "ready"),
    review("Black Rook", "done", "ready"),
  );
  assert.equal(reviewRows(pair)[0]!.family, null);
});

test("counts include gated checks as needing changes and failed calls as unavailable", () => {
  const board = entries(
    review("White Pawn", "done", "ready"),
    review("White Rook", "done", "revise", {
      review: {
        mode: "ready",
        verdict: "revise",
        defects: ["Gap"],
        reviewer: "CatKit checks",
        images: [],
      },
    }),
    review("White Knight", "working"),
    review("White Bishop", "failed"),
    review("White Queen", "done", "unavailable"),
  );
  assert.deepEqual(reviewCounts(board), {
    ready: 1,
    skipped: 0,
    revise: 1,
    running: 1,
    unavailable: 2,
    total: 5,
  });
  assert.deepEqual(reviewerLabels(board), ["GPT-6.1 Sol"]);
});

test("a model reviewed twice in one batch shows its latest review in its first place", () => {
  const board = entries(
    review("White Pawn", "done", "revise"),
    review("White Rook", "done", "ready"),
    review("White Pawn", "done", "ready"),
  );
  assert.deepEqual(
    board.map((entry) => [entry.name, entry.status]),
    [
      ["White Pawn", "ready"],
      ["White Rook", "ready"],
    ],
  );
});

test("default selection waits for the batch, then opens the first model needing changes", () => {
  const key = (board: ReviewEntry[]) => {
    const selected = defaultReviewSelection(board);
    return board.find((entry) => entry.key === selected)?.name ?? null;
  };
  assert.equal(key(entries(review("A Pawn", "done", "revise"), review("A Rook", "working"))), null);
  assert.equal(
    key(
      entries(
        review("A Pawn", "done", "ready"),
        review("A Rook", "done", "unavailable"),
        review("A Knight", "done", "revise"),
      ),
    ),
    "A Knight",
  );
  assert.equal(
    key(entries(review("A Pawn", "done", "ready"), review("A Rook", "failed"))),
    "A Rook",
  );
  assert.equal(
    key(entries(review("A Pawn", "done", "ready"), review("A Rook", "done", "ready"))),
    null,
  );
});

test("elapsed time spans the first call to the last result once all finish", () => {
  const timed = (name: string, startedAt: string, endedAt?: string) =>
    review(name, endedAt ? "done" : "working", endedAt ? "ready" : undefined, {
      startedAt,
      ...(endedAt ? { endedAt } : {}),
    });
  const finished = entries(
    timed("A Pawn", "2026-10-08T17:15:14.000Z", "2026-10-08T17:15:54.000Z"),
    timed("A Rook", "2026-10-08T17:15:15.000Z", "2026-10-08T17:16:52.000Z"),
  );
  assert.equal(reviewElapsedMs(finished), 98_000);
  const open = entries(
    timed("A Pawn", "2026-10-08T17:15:14.000Z", "2026-10-08T17:15:54.000Z"),
    timed("A Rook", "2026-10-08T17:15:15.000Z"),
  );
  assert.equal(reviewElapsedMs(open), undefined);
  assert.equal(reviewElapsedMs(entries(review("A Pawn", "done", "ready"))), undefined);
});

test("tool parts record when the call was requested and when its result arrived", () => {
  const input = { modelId: "m1", status: "ready" };
  const requested = updateToolMessages([], {
    type: "call.requested",
    meta: { at: "2026-10-08T17:15:14.000Z" },
    data: { callId: "call-1", capability: { kind: "tool", name: "edit_model" }, input },
  });
  const finished = updateToolMessages(
    requested,
    {
      type: "call.settled",
      meta: { at: "2026-10-08T17:15:54.000Z" },
      data: {
        callId: "call-1",
        outcome: "completed",
        output: { readyReview: { verdict: "ready", defects: [] } },
      },
    },
    { name: "edit_model", input },
  );
  const part = finished[0]!.parts[0] as ToolPart;
  assert.equal(part.startedAt, "2026-10-08T17:15:14.000Z");
  assert.equal(part.endedAt, "2026-10-08T17:15:54.000Z");
  assert.equal(part.review?.verdict, "ready");
});

test("a review call is one board with a tile per model, its own renders and carried verdicts", () => {
  const input = { models: ["white", "black"], scope: "Mitre slit fixed.", mode: "ready" };
  const requested = updateToolMessages([], {
    type: "call.requested",
    meta: { at: "2026-10-08T17:15:14.000Z" },
    data: { callId: "call-r", capability: { kind: "tool", name: "review" }, input },
  });
  // While it runs, every model it was asked about is already a tile.
  assert.deepEqual(
    entries(requested[0]!.parts[0] as ToolPart).map((entry) => [entry.key, entry.status]),
    [
      ["white", "running"],
      ["black", "running"],
    ],
  );
  const finished = updateToolMessages(
    requested,
    {
      type: "call.settled",
      meta: { at: "2026-10-08T17:16:14.000Z" },
      data: {
        callId: "call-r",
        outcome: "completed",
        output: {
          mode: "ready",
          reviewer: "GPT-6.1 Sol",
          reviews: [
            {
              modelId: "white",
              name: "White Bishop",
              verdict: "revise",
              defects: ["The slit is shallow."],
              reviewer: "GPT-6.1 Sol",
              revisionId: "w2",
            },
            {
              modelId: "black",
              name: "Black Bishop",
              verdict: "ready",
              defects: [],
              reviewer: "GPT-6.1 Sol",
              revisionId: "b1",
              carriedOver: true,
            },
          ],
          family: ["The slit is shallow."],
          images: [
            { path: "reviews/white/w2-ready-1.png", label: "Review sheet", modelId: "white" },
            { path: "reviews/black/b1-ready-1.png", label: "Review sheet", modelId: "black" },
            { path: "references/mood.png", label: "Reference: Moodboard" },
          ],
          consulted: [{ kind: "model", name: "Pawn", view: "front" }],
          usage: { modelId: "gpt-6.1-sol", inputTokens: 10, outputTokens: 2 },
        },
      },
    },
    { name: "review", input },
  );
  const call = finished[0]!.parts[0] as ToolPart;
  assert.equal(call.review?.verdict, "revise");
  assert.deepEqual(call.review?.defects, ["The slit is shallow."]);
  const done = entries(call);
  assert.deepEqual(
    done.map((entry) => [entry.key, entry.status, entry.tool.review?.carriedOver ?? false]),
    [
      ["white", "revise", false],
      ["black", "ready", true],
    ],
  );
  const white = done[0]!.tool.review!;
  assert.deepEqual(
    white.images.map((image) => image.path),
    ["reviews/white/w2-ready-1.png", "references/mood.png"],
  );
  assert.deepEqual(white.consulted, ["Pawn (front)"]);
  // A carried-over verdict saw none of this call's images.
  assert.deepEqual(done[1]!.tool.review!.images, []);
  assert.equal(done[1]!.tool.review!.consulted, undefined);
  assert.equal(white.revisionId, "w2");
  assert.equal(done[0]!.tool.endedAt, "2026-10-08T17:16:14.000Z");
  assert.deepEqual(reviewCounts(done), {
    ready: 1,
    skipped: 0,
    revise: 1,
    running: 0,
    unavailable: 0,
    total: 2,
  });
});
