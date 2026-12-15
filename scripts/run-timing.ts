/**
 * Prints where a pack's assistant turns spent their wall time:
 * pnpm timing [pack ID or name] [--json]
 * Defaults to the most recently updated pack in this checkout's data. Set
 * CATKIT_USER_DATA to read another CatKit data directory.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPack, listPacks } from "../src/main/store.ts";
import { formatDuration, summarizeTurnTiming } from "../src/shared/run-timing.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
process.env.CATKIT_DATA_DIR ??= path.join(
  process.env.CATKIT_USER_DATA ?? path.join(root, ".catkit-data"),
  "packs-data",
);

const args = process.argv.slice(2);
const json = args.includes("--json");
const query = args.find((arg) => arg !== "--json");
const summary = listPacks()
  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  .find((pack) => !query || pack.id === query || pack.name === query);
if (!summary) {
  console.error(query ? `No pack matches ${query}.` : "No packs found.");
  process.exit(1);
}
const pack = getPack(summary.id);
const threads = (pack.threads ?? []).flatMap((thread) => {
  const turns = (thread.usageByTurn ?? []).flatMap((turn) => summarizeTurnTiming(turn) ?? []);
  return turns.length ? [{ id: thread.id, title: thread.title, turns }] : [];
});
if (json) {
  console.log(JSON.stringify({ pack: { id: pack.id, name: pack.name }, threads }, null, 2));
  process.exit(0);
}
if (!threads.length) console.log(`"${pack.name}" has no timed assistant turns yet.`);
const phaseNames = [
  ...new Set(threads.flatMap((t) => t.turns.flatMap((turn) => Object.keys(turn.phases)))),
];
const columns = [
  "turn",
  "started",
  "wall",
  "model",
  ...phaseNames,
  "other tools",
  "compaction",
  "waiting",
  "steps",
  "tools",
  "tokens in/out",
];
for (const thread of threads) {
  console.log(`\n${pack.name} · ${thread.title}`);
  const rows = thread.turns.map((turn) => [
    turn.turnId,
    turn.startedAt.slice(11, 19),
    formatDuration(turn.wallMs),
    formatDuration(turn.modelMs),
    ...phaseNames.map((phase) => formatDuration(turn.phases[phase] ?? 0)),
    formatDuration(turn.otherToolMs),
    formatDuration(turn.compactionMs),
    formatDuration(turn.waitMs),
    String(turn.steps),
    String(turn.toolCalls),
    `${turn.inputTokens.toLocaleString()}/${turn.outputTokens.toLocaleString()}`,
  ]);
  const total = (pick: (turn: (typeof thread.turns)[number]) => number) =>
    formatDuration(thread.turns.reduce((sum, turn) => sum + pick(turn), 0));
  rows.push([
    "total",
    "",
    total((turn) => turn.wallMs),
    total((turn) => turn.modelMs),
    ...phaseNames.map((phase) => total((turn) => turn.phases[phase] ?? 0)),
    total((turn) => turn.otherToolMs),
    total((turn) => turn.compactionMs),
    total((turn) => turn.waitMs),
    "",
    "",
    "",
  ]);
  const widths = columns.map((column, index) =>
    Math.max(column.length, ...rows.map((row) => row[index]!.length)),
  );
  for (const row of [columns, ...rows])
    console.log(row.map((cell, index) => cell.padEnd(widths[index]!)).join("  "));
}
