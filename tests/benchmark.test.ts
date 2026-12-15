import assert from "node:assert/strict";
import test from "node:test";
import {
  benchmarkMatrix,
  blindEntries,
  estimateRuns,
  expectedVerdict,
  majority,
  mergeRatings,
  parseBoardExport,
  parseBuilder,
  parseRole,
  profileUsd,
  reviewerStats,
  roleSpec,
  spearman,
  usageLimitPattern,
  wouldExceed,
  type BoardKey,
  type ReviewResult,
} from "../scripts/benchmark-lib.ts";
import { runReviews, type ReportEvent } from "../scripts/run-report-lib.ts";

const near = (actual: number | null | undefined, expected: number) =>
  assert.ok(
    actual !== null && actual !== undefined && Math.abs(actual - expected) < 1e-9,
    `${actual} ≠ ${expected}`,
  );

test("roles parse with an optional effort and reject unknown models", () => {
  assert.deepEqual(parseRole("gpt-6.1-sol:high"), {
    model: "gpt-6.1-sol",
    reasoning: "high",
  });
  assert.deepEqual(parseRole("claude-haiku-5-5"), { model: "claude-haiku-5-5", reasoning: "high" });
  // OpenCode Go keeps its own effort.
  assert.deepEqual(parseRole("opencode-go/kimi-k3:low"), {
    model: "opencode-go/kimi-k3",
    reasoning: null,
  });
  assert.equal(roleSpec(parseRole("gpt-6-sol")), "gpt-6.1-sol:high");
  assert.throws(() => parseRole("gpt-5"), /Unknown model/);
  assert.throws(() => parseRole("gpt-6-luna:max"), /Unknown effort/);
});

test("the matrix runs every builder once per trial before the next trial", () => {
  const runs = benchmarkMatrix([
    parseBuilder("gpt-6-luna", 2),
    parseBuilder("opencode-go/kimi-k3@1", 2),
    parseBuilder("claude-opus-5-5:high@3", 2),
    parseBuilder("gpt-6-luna:high", 2),
  ]);
  assert.deepEqual(
    runs.map((run) => run.id),
    [
      "gpt-6-luna-high-t1",
      "opencode-go-kimi-k3-t1",
      "claude-opus-5-5-high-t1",
      "gpt-6-luna-high-t2",
      "claude-opus-5-5-high-t2",
      "claude-opus-5-5-high-t3",
    ],
  );
  assert.throws(() => benchmarkMatrix([parseBuilder("gpt-6-luna", 0)]), /Trials/);
  assert.throws(() => benchmarkMatrix([]), /at least one/);
});

test("a billed run is not started when its model's priciest run would pass the limit", () => {
  assert.equal(wouldExceed(45, [], 50), false);
  assert.equal(wouldExceed(45, [2, 4], 50), false);
  assert.equal(wouldExceed(45, [2, 6], 50), true);
  assert.ok(usageLimitPattern.test("You've hit your usage limit. Try again later."));
  assert.ok(usageLimitPattern.test('{"type":"usage_limit_reached"}'));
  assert.ok(!usageLimitPattern.test("The reviewer found a floating ear."));
});

test("the board shuffles runs under anonymous sequential IDs", () => {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const runs = ["a-t1", "b-t1", "c-t1", "d-t1"];
  const entries = blindEntries(runs, random);
  assert.deepEqual(
    entries.map((entry) => entry.id),
    ["K01", "K02", "K03", "K04"],
  );
  assert.deepEqual(entries.map((entry) => entry.runId).sort(), runs);
  assert.notDeepEqual(
    entries.map((entry) => entry.runId),
    runs,
  );
});

const key: BoardKey = {
  board: "knight-test",
  createdAt: "",
  entries: [
    { id: "K01", runId: "luna-t1" },
    { id: "K02", runId: "haiku-t1" },
    { id: "K03", runId: "sol-t1" },
  ],
};

test("board exports are checked against the key", () => {
  const parsed = parseBoardExport(
    {
      board: "knight-test",
      rater: " Robin ",
      exportedAt: "2026-10-08T12:00:00Z",
      ratings: [{ id: "K01", score: 4, ship: true, notes: " clean " }, { id: "K02" }],
    },
    key,
  );
  assert.equal(parsed.rater, "Robin");
  assert.deepEqual(parsed.ratings, [
    { id: "K01", score: 4, ship: true, notes: "clean" },
    { id: "K02", score: null, ship: null, notes: "" },
  ]);
  assert.throws(() => parseBoardExport({ board: "other", ratings: [] }, key), /board other/);
  assert.throws(
    () => parseBoardExport({ board: "knight-test", ratings: [{ id: "K09" }] }, key),
    /no entry/,
  );
  assert.throws(
    () => parseBoardExport({ board: "knight-test", ratings: [{ id: "K01", score: 6 }] }, key),
    /1 to 5/,
  );
  assert.throws(() => parseBoardExport({}, key), /no ratings/);
});

test("several raters merge into a mean score and a majority ship call", () => {
  const exports = [
    { rater: "Robin", score: [4, 2, null], ship: [true, false, true] },
    { rater: "Ana", score: [5, 1, null], ship: [true, true, null] },
  ].map(({ rater, score, ship }) =>
    parseBoardExport(
      {
        board: "knight-test",
        rater,
        ratings: key.entries.map((entry, index) => ({
          id: entry.id,
          score: score[index],
          ship: ship[index],
          notes: index === 0 ? `${rater} note` : "",
        })),
      },
      key,
    ),
  );
  const merged = mergeRatings(exports, key);
  near(merged[0]!.score, 4.5);
  assert.equal(merged[0]!.ship, true);
  assert.deepEqual(merged[0]!.notes, ["Robin: Robin note", "Ana: Ana note"]);
  // An even split decides nothing, and gets no case.
  assert.equal(merged[1]!.ship, null);
  assert.equal(expectedVerdict(merged[1]!), undefined);
  assert.equal(merged[2]!.score, null);
  assert.equal(expectedVerdict(merged[2]!), "ready");
  assert.equal(expectedVerdict({ ship: false }), "revise");
});

test("rank correlation handles ties and needs three items", () => {
  near(spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  near(spearman([1, 2, 3, 4], [4, 3, 2, 1]), -1);
  near(spearman([1, 2, 2, 3], [1, 2, 2, 3]), 1);
  assert.equal(spearman([1, 2], [1, 2]), null);
  assert.equal(spearman([1, 1, 1], [1, 2, 3]), null);
  assert.equal(majority(["ready", "revise"]), undefined);
  assert.equal(majority(["ready", "revise", "revise"]), "revise");
});

test("reviewer stats count agreement, false passes and fails, and consistency", () => {
  const verdict = (
    reviewer: string,
    name: string,
    run: number,
    value: "ready" | "revise",
  ): ReviewResult => ({
    case: name,
    reviewer,
    run,
    verdict: value,
    judgeMs: 1000 * run,
    billedUsd: 0.01,
    apiUsd: 0.02,
    usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
  });
  const results: ReviewResult[] = [
    // The human failed K01 and its twin, and passed K02.
    verdict("sol", "K01", 1, "ready"),
    verdict("sol", "K01", 2, "revise"),
    verdict("sol", "K01-mint", 1, "revise"),
    verdict("sol", "K01-mint", 2, "revise"),
    verdict("sol", "K02", 1, "ready"),
    verdict("sol", "K02", 2, "ready"),
    verdict("haiku", "K01", 1, "revise"),
    verdict("haiku", "K02", 1, "revise"),
    { case: "K02", reviewer: "haiku", run: 2, error: "no JSON" },
  ];
  const [sol, haiku] = reviewerStats(results, [
    { case: "K01", verdict: "revise", geometry: "g1" },
    { case: "K01-mint", verdict: "revise", geometry: "g1" },
    { case: "K02", verdict: "ready", geometry: "g2" },
  ]);
  assert.equal(sol!.reviewer, "sol");
  near(sol!.readyRate, 3 / 6);
  near(sol!.agreement, 5 / 6);
  assert.equal(sol!.falsePasses, 1);
  near(sol!.falsePassRate, 1 / 4);
  assert.equal(sol!.falseFails, 0);
  // K01 split between runs; the twin and K02 were steady.
  near(sol!.repeatConsistency, 2 / 3);
  // K01's runs tie, so it has no majority to match its twin's.
  near(sol!.geometryConsistency, 0);
  near(sol!.medianMs, 1500);
  near(sol!.billedUsd, 0.06);
  near(sol!.apiUsd, 0.12);
  assert.equal(haiku!.errors, 1);
  near(haiku!.agreement, 1 / 2);
  assert.equal(haiku!.falseFails, 1);
  assert.equal(haiku!.repeatConsistency, null);
  assert.equal(haiku!.geometryConsistency, null);
});

test("panel scores compare with the human's", () => {
  const scored = (name: string, score: number, ship: boolean): ReviewResult => ({
    case: name,
    reviewer: "sol",
    run: 1,
    score,
    ship,
  });
  const [sol] = reviewerStats(
    [scored("K01", 2, false), scored("K02", 4, true), scored("K03", 5, false)],
    [
      { case: "K01", verdict: "revise", score: 1 },
      { case: "K02", verdict: "ready", score: 4 },
      { case: "K03", verdict: "ready", score: 4.5 },
    ],
  );
  near(sol!.panel!.meanScore, 11 / 3);
  near(sol!.panel!.mae, (1 + 0 + 0.5) / 3);
  near(sol!.panel!.spearman, 1);
  near(sol!.panel!.shipAgreement, 2 / 3);
});

test("estimates use a model's own runs, or bound it with the others' token mix", () => {
  const profile = {
    inputTokens: 1_000_000,
    outputTokens: 100_000,
    cacheReadTokens: 800_000,
    cacheWriteTokens: 0,
    longShare: 0,
  };
  // Sonnet: 200K uncached × $2 + 800K cached × $0.10 + 100K out × $10 per million.
  near(profileUsd("claude-sonnet-5-5", profile), 0.4 + 0.08 + 1);
  // Haiku's long-prompt rates are five times its standard ones.
  near(
    profileUsd("claude-haiku-5-5", { ...profile, longShare: 0.5 }),
    (0.5 + 2.5) * (0.02 + 0.008 + 0.05),
  );
  assert.equal(profileUsd("opencode-go/kimi-k3", profile), undefined);
  const [luna, sonnet, kimi] = estimateRuns(
    [{ model: "gpt-6-luna", wallMs: 600_000, billedUsd: 0, apiUsd: 0.1, profile }],
    ["gpt-6-luna", "claude-sonnet-5-5", "opencode-go/kimi-k3"],
    3,
  );
  assert.equal(luna!.measured, true);
  near(luna!.usd!.low, 0.3);
  assert.equal(luna!.billed, false);
  near(luna!.minutes.high, 30);
  assert.equal(sonnet!.measured, false);
  near(sonnet!.usd!.high, 3 * 1.48);
  assert.equal(sonnet!.billed, true);
  assert.equal(kimi!.usd, null);
});

test("run reviews include edit_model verdicts, review calls and carried-over verdicts", () => {
  const result = (output: unknown, at: string): ReportEvent => ({
    type: "call.settled",
    meta: { at },
    data: { callId: at, outcome: "completed", output },
  });
  const reviews = runReviews([
    result(
      {
        name: "Knight",
        readyReview: { verdict: "revise", reviewer: "CatKit checks", defects: ["Floating ear"] },
      },
      "1",
    ),
    result(
      {
        mode: "ready",
        reviewer: "GPT-6.1 Sol",
        reviews: [
          { name: "Knight", verdict: "revise", reviewer: "GPT-6.1 Sol", defects: ["Boxy muzzle"] },
          {
            name: "Rook",
            verdict: "ready",
            reviewer: "GPT-6.1 Sol",
            defects: [],
            carriedOver: true,
          },
        ],
      },
      "2",
    ),
    { type: "turn.settled", meta: { at: "3" }, data: { outcome: "completed" } },
  ]);
  assert.deepEqual(
    reviews.map(({ kind, verdict, reviewer, defects, ...rest }) => ({
      kind,
      verdict,
      reviewer,
      defects,
      ...rest,
    })),
    [
      {
        kind: "ready",
        verdict: "revise",
        reviewer: "CatKit checks",
        defects: ["Floating ear"],
        at: "1",
      },
      {
        kind: "ready",
        verdict: "revise",
        reviewer: "GPT-6.1 Sol",
        defects: ["Boxy muzzle"],
        at: "2",
        model: "Knight",
      },
      {
        kind: "ready",
        verdict: "ready",
        reviewer: "GPT-6.1 Sol",
        defects: [],
        at: "2",
        model: "Rook",
        carriedOver: true,
      },
    ],
  );
});

test("style boards take a style fit, merged like the score and checked against the human's", () => {
  const styleKey: BoardKey = {
    board: "well-test",
    createdAt: "",
    entries: blindEntries(["a-t1", "b-t1", "c-t1"], () => 0, "W"),
  };
  assert.deepEqual(
    styleKey.entries.map((entry) => entry.id),
    ["W01", "W02", "W03"],
  );
  const rate = (rater: string, styles: Array<number | null>) =>
    parseBoardExport(
      {
        board: "well-test",
        rater,
        ratings: styleKey.entries.map((entry, index) => ({
          id: entry.id,
          score: 3,
          ship: true,
          style: styles[index],
        })),
      },
      styleKey,
    );
  const merged = mergeRatings([rate("Robin", [4, 2, null]), rate("Ana", [2, 2, null])], styleKey);
  assert.deepEqual(
    merged.map((rating) => rating.style),
    [3, 2, null],
  );
  assert.throws(
    () => parseBoardExport({ board: "well-test", ratings: [{ id: "W01", style: 7 }] }, styleKey),
    /style fit/,
  );
  const panel = (name: string, score: number, style: number): ReviewResult => ({
    case: name,
    reviewer: "sol",
    run: 1,
    score,
    style,
    ship: true,
  });
  const [sol] = reviewerStats(
    [panel("W01", 4, 4), panel("W02", 3, 1), panel("W03", 4, 3)],
    [
      { case: "W01", verdict: "ready", score: 4, style: 5 },
      { case: "W02", verdict: "revise", score: 2, style: 2 },
      { case: "W03", verdict: "ready", score: 4, style: 3 },
    ],
  );
  near(sol!.panel!.meanStyle, 8 / 3);
  near(sol!.panel!.styleMae, (1 + 1 + 0) / 3);
  near(sol!.panel!.styleSpearman, 1);
});
