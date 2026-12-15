/**
 * Speed, cost and outcome of an agent run in a pack thread:
 *
 *   pnpm run-report <pack ID or name> [--thread <ID or title>]
 *     [--session wrun_… [--turns 0-2]] [--from <ISO time>] [--to <ISO time>]
 *     [--events <eval .events.ndjson>] [--review-usd <each>] [--out report.json] [--json]
 *   pnpm run-report --compare before.json [after.json]
 *
 * With one --compare file, the report built from the other arguments is "after".
 * Each settled turn runs in a fresh Eve session, so without --session the report
 * covers every session the thread recorded usage for; --turns needs --session.
 * --review-usd prices judged reviews that recorded no usage (runs before reviews
 * reported it) at a separately measured API-equivalent price each.
 * Reads Eve's local session stream and traces under .eve (EVE_DIR to
 * change) and pack data under .catkit-data (CATKIT_USER_DATA to change). Without
 * the session stream it falls back to the usage the app recorded in the thread.
 * Chat memory summaries, composer predictions and titles come from the thread's call log
 * (chat-memory/<thread>/background-calls.jsonl), by when they started.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readStreamLine } from "../src/shared/eve-stream.ts";
import type { Pack } from "../src/shared/pack.ts";
import type { BackgroundCall } from "../src/shared/chat-threads.ts";
import {
  buildRunReport,
  eventsFromUsage,
  formatComparison,
  formatReport,
  mergeSessions,
  parseTurns,
  selectBackgroundCalls,
  selectEvents,
  turnStarts,
  type ReportEvent,
  type RunReport,
  type TraceSpan,
} from "./run-report-lib.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const userData = process.env.CATKIT_USER_DATA ?? path.join(root, ".catkit-data");
const eveDir = process.env.EVE_DIR ?? path.join(root, ".eve");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    thread: { type: "string" },
    session: { type: "string" },
    turns: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    events: { type: "string" },
    out: { type: "string" },
    json: { type: "boolean" },
    compare: { type: "string" },
    "review-usd": { type: "string" },
  },
});

if (values.turns && !values.session && !values.events)
  throw new Error(
    "--turns counts turns within one session; pass --session, or use --from and --to.",
  );

const readReport = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as RunReport;

if (values.compare && (positionals.length === 0 || positionals[0]!.endsWith(".json"))) {
  const after = positionals[0];
  if (!after) throw new Error("Pass the report to compare with, or a pack to build it from.");
  console.log(formatComparison(readReport(values.compare), readReport(after)));
  process.exit(0);
}

/**
 * One chunk file's text. It holds an end-of-stream flag byte, then frames of a 4-byte
 * big-endian length and a payload tagged "devl": a devalue array whose last string is
 * the written bytes in base64. The empty end-of-stream chunk has no frame.
 */
function chunkText(raw: Buffer): string {
  let text = "";
  for (let at = 1; at + 4 <= raw.length;) {
    const length = raw.readUInt32BE(at);
    const payload = raw.subarray(at + 4, at + 4 + length);
    at += 4 + length;
    if (payload.subarray(0, 4).toString("latin1") !== "devl") continue;
    const value = JSON.parse(payload.subarray(4).toString("utf8"));
    const base64 = Array.isArray(value) ? value.findLast((item) => typeof item === "string") : "";
    text += Buffer.from(base64 ?? "", "base64").toString("utf8");
  }
  return text;
}

/** The session's events from the local Workflow world, where `eve dev` keeps streams. */
function sessionEvents(sessionId: string): ReportEvent[] {
  const dir = path.join(
    eveDir,
    ".workflow-data/streams/chunks",
    `strm_${sessionId.replace(/^wrun_/, "")}_user`,
  );
  if (!fs.existsSync(dir)) return [];
  // Chunk IDs sort in write order; each stored line of the stream is one more position.
  const lines = fs
    .readdirSync(dir)
    .sort()
    .flatMap((file) => chunkText(fs.readFileSync(path.join(dir, file))).split("\n"))
    .filter((line) => line.trim());
  const events: ReportEvent[] = [];
  let lastAt: string | undefined;
  for (const [line, text] of lines.entries()) {
    const read = readStreamLine(JSON.parse(text), line, lastAt);
    if (read.kind === "outdated") {
      console.error(`Session ${sessionId} predates Eve's v27 stream; leaving it out.`);
      return [];
    }
    if (read.kind !== "events") continue;
    lastAt = read.at ?? lastAt;
    events.push(...read.events);
  }
  return events;
}

/** Tool and model-call spans from Eve's local OTLP traces for one session. */
function traceSpans(sessionId: string): TraceSpan[] {
  const tracesDir = path.join(eveDir, "traces/v1");
  if (!fs.existsSync(tracesDir)) return [];
  const all: Array<{
    id: string;
    parent?: string;
    name: string;
    start: number;
    end: number;
    attrs: Record<string, unknown>;
  }> = [];
  for (const trace of fs.readdirSync(tracesDir)) {
    const segments = path.join(tracesDir, trace, "segments");
    if (!fs.existsSync(segments)) continue;
    for (const file of fs.readdirSync(segments)) {
      const text = fs.readFileSync(path.join(segments, file), "utf8");
      if (!text.includes(sessionId)) continue;
      for (const resource of JSON.parse(text).resourceSpans ?? [])
        for (const scope of resource.scopeSpans ?? [])
          for (const span of scope.spans ?? []) {
            const attrs = Object.fromEntries(
              (span.attributes ?? []).map(
                (item: { key: string; value: Record<string, unknown> }) => [
                  item.key,
                  Object.values(item.value)[0],
                ],
              ),
            );
            if (attrs["agent.run.id"] !== sessionId) continue;
            all.push({
              id: span.spanId,
              parent: span.parentSpanId,
              name: span.name,
              start: Number(BigInt(span.startTimeUnixNano) / 1_000_000n),
              end: Number(BigInt(span.endTimeUnixNano) / 1_000_000n),
              attrs,
            });
          }
    }
  }
  const steps = new Map(
    all.filter((span) => span.name === "agent.step").map((span) => [span.id, span]),
  );
  return all.flatMap((span): TraceSpan[] => {
    if (span.name.startsWith("execute_tool "))
      return [
        {
          kind: "tool",
          start: span.start,
          end: span.end,
          callId: String(span.attrs["gen_ai.tool.call.id"]),
        },
      ];
    const step = span.name.startsWith("chat ") && span.parent ? steps.get(span.parent) : undefined;
    return step
      ? [
          {
            kind: "model",
            start: span.start,
            end: span.end,
            turnId: String(step.attrs["agent.turn.id"]),
            stepIndex: Number(step.attrs["agent.step.index"]),
          },
        ]
      : [];
  });
}

/** The thread's background calls; empty for threads from before the log. */
function backgroundCalls(packId: string, threadId: string): BackgroundCall[] {
  const file = path.join(
    userData,
    "packs-data/packs",
    packId,
    "chat-memory",
    threadId,
    "background-calls.jsonl",
  );
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as BackgroundCall);
}

function findPack(query: string): Pack {
  const packsDir = path.join(userData, "packs-data/packs");
  for (const id of fs.readdirSync(packsDir)) {
    const file = path.join(packsDir, id, "pack.json");
    if (!fs.existsSync(file)) continue;
    const pack = JSON.parse(fs.readFileSync(file, "utf8")) as Pack;
    if (pack.id === query || pack.name === query) return pack;
  }
  throw new Error(`No pack matches ${query}.`);
}

let report: RunReport;
const reviewUsdEach = values["review-usd"] ? Number(values["review-usd"]) : undefined;
const selection = {
  ...(values.turns ? { turns: parseTurns(values.turns) } : {}),
  ...(values.from ? { from: values.from } : {}),
  ...(values.to ? { to: values.to } : {}),
};
if (values.events && !positionals[0]) {
  const events = fs
    .readFileSync(values.events, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as ReportEvent);
  report = buildRunReport(selectEvents(events, selection), {
    run: { events: values.events },
    ...(reviewUsdEach ? { reviewUsdEach } : {}),
  });
} else {
  if (!positionals[0]) throw new Error("Pass a pack ID or name.");
  const pack = findPack(positionals[0]);
  const threads = pack.threads ?? [];
  const thread = values.thread
    ? threads.find((item) => item.id === values.thread || item.title === values.thread)
    : (threads.find((item) => item.id === pack.activeThreadId) ?? threads[0]);
  if (!thread) throw new Error(`No thread matches ${values.thread ?? "the pack"}.`);
  // Each settled turn starts a fresh Eve session, so a run spans the sessions the
  // thread recorded usage for (its last 30 turns) unless --session picks one.
  const sessionIds = values.session
    ? [values.session]
    : [
        ...new Set(
          [...(thread.usageByTurn ?? []).map((turn) => turn.sessionId), thread.sessionId].filter(
            (id): id is string => typeof id === "string",
          ),
        ),
      ];
  const run = {
    pack: pack.name,
    packId: pack.id,
    thread: thread.title,
    threadId: thread.id,
    ...(values.session ? { sessionId: values.session } : { sessionIds }),
  };
  const context = {
    run,
    ...(reviewUsdEach ? { reviewUsdEach } : {}),
    models: pack.models,
    imageSpend: Object.fromEntries(
      (thread.spend?.images.callIds ?? []).map((id) => [
        id,
        thread.spend!.images.usd / thread.spend!.images.count,
      ]),
    ),
  };
  // One session keeps Eve's turn IDs for --turns; several get a session prefix.
  const merged = !values.events && !values.session;
  const events = values.events
    ? fs
        .readFileSync(values.events, "utf8")
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as ReportEvent)
    : merged
      ? mergeSessions(sessionIds.map((id) => ({ sessionId: id, events: sessionEvents(id) })))
      : sessionEvents(values.session!);
  const calls = backgroundCalls(pack.id, thread.id);
  const withCalls = (all: ReportEvent[], selected: ReportEvent[]) => ({
    ...context,
    backgroundCalls: selectBackgroundCalls(
      calls,
      selected,
      turnStarts(all, thread.usageByTurn),
      values.to,
    ),
  });
  if (events.length) {
    const spans = values.events
      ? []
      : sessionIds.flatMap((id) =>
          traceSpans(id).map((span) =>
            merged && span.turnId ? { ...span, turnId: `${id}:${span.turnId}` } : span,
          ),
        );
    const selected = selectEvents(events, selection);
    report = buildRunReport(selected, { ...withCalls(events, selected), spans });
  } else {
    console.error("No Eve session events found; using the usage the app recorded.");
    const turns = (thread.usageByTurn ?? [])
      .filter((turn) => !values.session || turn.sessionId === values.session)
      .map((turn) =>
        merged ? { ...turn, turnId: `${turn.sessionId ?? ""}:${turn.turnId}` } : turn,
      );
    const all = eventsFromUsage(turns);
    const selected = selectEvents(all, selection);
    report = buildRunReport(selected, {
      ...withCalls(all, selected),
      timingSource: "recorded-usage",
    });
  }
}

if (values.out) {
  fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
  fs.writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`);
}
if (values.compare) console.log(formatComparison(readReport(values.compare), report));
else console.log(values.json ? JSON.stringify(report, null, 2) : formatReport(report));
