/**
 * Which models build well and which review well, on one fixed subject (the
 * chess knight by default). Every step reads and writes one benchmark folder,
 * .catkit-data/benchmarks/<subject> unless --dir says otherwise:
 *
 *   pnpm benchmark build --builders gpt-6-luna@3,claude-haiku-5-5@2
 *     [--trials 2] [--reviewer gpt-6.1-sol:high] [--spend-limit 50] [--redo-failed]
 *   pnpm benchmark board [--serve [port]]
 *   pnpm benchmark cases --twins
 *   pnpm eval:review --cases <dir>/cases --reviewer … --runs 3
 *     --json <dir>/reviews/verdicts.json   (and --panel --json <dir>/reviews/panel.json)
 *   pnpm benchmark import [<ratings.json>...]
 *   pnpm benchmark report --out <folder>
 *
 * build runs the model-benchmark eval once per builder and trial, trial by
 * trial, each in a fresh pack against the running dev app, with the same
 * reviewer for all. It skips finished runs, so an interrupted matrix resumes;
 * it stops on a Codex usage limit and does not start a billed run that would
 * likely pass --spend-limit. Two runners, each with its own checkout copy, app
 * and Blender, can share one folder with --dir. board writes a self-contained
 * HTML page showing every result blind and shuffled, for a human to score;
 * board --serve serves it on 127.0.0.1 (8765 by default) and saves every change
 * to board/ratings.json, without regenerating it. cases turns every result
 * into a reviewer case (--twins adds each recoloured: the same geometry in
 * another colourway), so reviewers can run while the human rates. import
 * reads board/ratings.json, or copied exports, back into expected verdicts,
 * and report scores the saved reviewer answers against them.
 * Builds and twins render with Blender on CATKIT_BLENDER_PORT.
 */
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { defaultReviewer, roleLabel } from "../src/shared/agent-setup.ts";
import { conductorModelLabel, conductorModels } from "../src/shared/models.ts";
import { runBlenderJob } from "../agent/lib/blender-job.ts";
import { renderBlenderPreview } from "../agent/lib/blender-preview.ts";
import {
  addFixture,
  createPack,
  getPack,
  importModel,
  saveReviewRender,
  updateModel,
  updatePack,
} from "../src/main/store.ts";
import { sampleFixtures } from "../src/shared/pack.ts";
import {
  allRoles,
  benchmarkMatrix,
  billedPerToken,
  blindEntries,
  estimateRuns,
  expectedVerdict,
  mean,
  mergeRatings,
  minutes,
  parseBoardExport,
  parseBuilder,
  parseRole,
  percent,
  profileUsd,
  reviewerStats,
  roleSpec,
  scoreRubric,
  styleRubric,
  table,
  usageLimitPattern,
  usd,
  wouldExceed,
  type BoardKey,
  type CaseTruth,
  type HumanRating,
  type ReviewerStats,
  type ReviewResult,
  type TokenProfile,
} from "./benchmark-lib.ts";
import type { RunReport } from "./run-report-lib.ts";
import type { ReviewCase } from "./eval-review.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
process.env.CATKIT_APP_ROOT ??= root;
// Review packs for style cases live in this checkout's own pack data.
process.env.CATKIT_DATA_DIR ??= path.join(
  process.env.CATKIT_USER_DATA ?? path.join(root, ".catkit-data"),
  "packs-data",
);
const base = process.env.INIT_CWD ?? process.cwd();

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: "string" },
    subject: { type: "string", default: "knight" },
    builders: { type: "string" },
    trials: { type: "string", default: "1" },
    reviewer: { type: "string" },
    twins: { type: "boolean" },
    out: { type: "string" },
    "full-trials": { type: "string", default: "3" },
    "full-runs": { type: "string", default: "3" },
    "spend-limit": { type: "string" },
    estimate: { type: "boolean" },
    serve: { type: "boolean" },
    "redo-failed": { type: "boolean" },
    "call-minutes": { type: "string", default: "3" },
    "build-minutes": { type: "string", default: "20" },
    "suspicious-minutes": { type: "string", default: "15" },
  },
});
const [command, ...rest] = positionals;
const subject = values.subject!;
const dir = path.resolve(
  base,
  values.dir ?? path.join(root, ".catkit-data", "benchmarks", subject),
);
/** What differs between subjects: naming, the reference, colour twins and style fit. */
const subjectSettings: Record<
  string,
  {
    name: string;
    prefix: string;
    reference?: { file: string; name: string };
    twins: boolean;
    /** Judged against the pack's Kenney models: staged renders, review packs, style fit. */
    style: boolean;
  }
> = {
  knight: {
    name: "Knight",
    prefix: "K",
    reference: { file: "references/chess-knight-concept.png", name: "Chess knight concept" },
    twins: true,
    style: false,
  },
  well: { name: "Village well", prefix: "W", twins: false, style: true },
  "gas-pump": { name: "Gas pump", prefix: "G", twins: false, style: false },
  doll: { name: "Porcelain doll", prefix: "D", twins: false, style: false },
};
const settings = subjectSettings[subject] ?? {
  name: subject,
  prefix: "R",
  twins: true,
  style: false,
};
const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8")) as T;
const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

type Matrix = {
  subject: string;
  reviewer: string;
  trials: number;
  builders: string[];
  runs: Array<{
    id: string;
    builder: string;
    trial: number;
    exit?: number;
    minutes?: number;
    finishedAt?: string;
    /** The agent ran past --suspicious-minutes, including runs that timed out. */
    suspicious?: boolean;
    timedOut?: boolean;
    checkout?: string;
  }>;
};
type RunRecord = {
  builder: string;
  reviewer: string;
  request: string;
  status: string;
  /** The run hit the build time limit; what the pack held then is the result. */
  timedOut?: boolean;
  /** The agent session failed, such as a provider error; what it built still counts. */
  error?: string;
  followUp: boolean;
  evalMs: number;
  reviews: Array<{
    kind: string;
    verdict: string;
    reviewer: string;
    defects: string[];
    carriedOver?: true;
  }>;
  triangles?: number;
  materials?: number;
  size?: number[];
  contacts?: Array<{ kind: string; parts: string[] }>;
};

const runDir = (id: string) => path.join(dir, "runs", id, subject);
const matrixFile = path.join(dir, "matrix.json");
const keyFile = path.join(dir, "board", "key.json");

function readRun(id: string) {
  const folder = runDir(id);
  const record = fs.existsSync(path.join(folder, "run.json"))
    ? readJson<RunRecord>(path.join(folder, "run.json"))
    : undefined;
  const report = fs.existsSync(path.join(folder, "report.json"))
    ? readJson<RunReport>(path.join(folder, "report.json"))
    : undefined;
  const sheet = path.join(folder, "review.png");
  return { folder, record, report, sheet: fs.existsSync(sheet) ? sheet : undefined };
}

// build

/** Billed spend so far in this benchmark folder: every build plus saved reviewer runs. */
function billedSoFar(): { total: number; byModel: Map<string, number[]> } {
  const byModel = new Map<string, number[]>();
  let total = 0;
  const runs = fs.existsSync(path.join(dir, "runs")) ? fs.readdirSync(path.join(dir, "runs")) : [];
  for (const id of runs) {
    const { record, report } = readRun(id);
    if (!record || !report) continue;
    total += report.cost.totalUsd;
    const model = parseRole(record.builder).model;
    byModel.set(model, [...(byModel.get(model) ?? []), report.cost.totalUsd]);
  }
  const reviews = path.join(dir, "reviews");
  if (fs.existsSync(reviews))
    for (const name of fs.readdirSync(reviews).filter((file) => file.endsWith(".json")))
      for (const result of readJson<{ results: ReviewResult[] }>(path.join(reviews, name)).results)
        total += result.billedUsd ?? 0;
  return { total, byModel };
}

/** Runs one eval, echoing its output and keeping the tail to look for a plan limit. */
function runEval(env: Record<string, string>): Promise<{ exit: number; tail: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [path.join(root, "scripts/eval-agent.mjs"), "model-benchmark"],
      { cwd: root, stdio: ["inherit", "pipe", "pipe"], env: { ...process.env, ...env } },
    );
    let tail = "";
    const keep = (chunk: Buffer, stream: NodeJS.WriteStream) => {
      stream.write(chunk);
      tail = (tail + chunk.toString()).slice(-20_000);
    };
    child.stdout.on("data", (chunk: Buffer) => keep(chunk, process.stdout));
    child.stderr.on("data", (chunk: Buffer) => keep(chunk, process.stderr));
    child.on("close", (code) => resolve({ exit: code ?? 1, tail }));
  });
}

async function build() {
  const trials = Number(values.trials);
  const builders =
    values.builders === "all" || !values.builders
      ? allRoles().map((role) => ({ role, trials }))
      : values.builders.split(",").map((spec) => parseBuilder(spec.trim(), trials));
  const reviewer = values.reviewer ? parseRole(values.reviewer) : defaultReviewer;
  const matrix = benchmarkMatrix(builders);
  const limit = values["spend-limit"] ? Number(values["spend-limit"]) : undefined;
  const suspiciousMs = Number(values["suspicious-minutes"]) * 60_000;
  if (!process.env.CATKIT_BLENDER_PORT)
    console.warn(
      "CATKIT_BLENDER_PORT is not set: start a Blender with `node bin/catkit.mjs blender serve --port 9891` and set it to that port.",
    );
  // Read and written per run, so two lanes with their own app and Blender can share a folder.
  const update = (change: (saved: Matrix) => void) => {
    const saved: Matrix = fs.existsSync(matrixFile)
      ? readJson<Matrix>(matrixFile)
      : { subject, reviewer: roleSpec(reviewer), trials: 0, builders: [], runs: [] };
    if (saved.reviewer !== roleSpec(reviewer))
      throw new Error(
        `${dir} was built with reviewer ${saved.reviewer}; use another --dir for ${roleSpec(reviewer)}.`,
      );
    change(saved);
    writeJson(matrixFile, saved);
  };
  update((saved) => {
    saved.trials = Math.max(saved.trials, ...builders.map((item) => item.trials));
    saved.builders = [
      ...new Set([...saved.builders, ...builders.map((item) => roleSpec(item.role))]),
    ];
  });
  const skipped: string[] = [];
  for (const run of matrix) {
    const { record } = readRun(run.id);
    if (record && record.status !== "none" && !(values["redo-failed"] && record.error)) {
      console.log(
        `${run.id}: done (${record.status}${record.error ? ", session failed" : ""}), skipped.`,
      );
      traceReport(run.id);
      continue;
    }
    if (limit !== undefined && billedPerToken(run.builder.model)) {
      const { total, byModel } = billedSoFar();
      if (wouldExceed(total, byModel.get(run.builder.model) ?? [], limit)) {
        console.log(
          `${run.id}: not started; $${total.toFixed(2)} billed so far and its model's priciest run would pass $${limit}.`,
        );
        skipped.push(run.id);
        continue;
      }
      console.log(`Billed so far: $${total.toFixed(2)} of about $${limit}.`);
    }
    // Lanes share one queue: the first to claim a run builds it.
    const claim = path.join(dir, "runs", run.id, "claim.json");
    fs.mkdirSync(path.dirname(claim), { recursive: true });
    try {
      fs.writeFileSync(claim, JSON.stringify({ checkout: root, at: new Date().toISOString() }), {
        flag: "wx",
      });
    } catch {
      console.log(`${run.id}: claimed by another runner, skipped.`);
      continue;
    }
    console.log(`\n${run.id}: building with ${roleLabel(run.builder)}, trial ${run.trial}…`);
    const started = Date.now();
    const { exit, tail } = await runEval({
      CATKIT_BENCHMARK_SUBJECT: subject,
      CATKIT_BENCHMARK_MODEL: roleSpec(run.builder),
      CATKIT_BENCHMARK_REVIEWER: roleSpec(reviewer),
      CATKIT_BENCHMARK_OUT: path.join(dir, "runs"),
      CATKIT_BENCHMARK_ROUND: run.id,
      CATKIT_BENCHMARK_MINUTES: values["build-minutes"]!,
    });
    const built = readRun(run.id).record as (RunRecord & { timedOut?: boolean }) | undefined;
    update((saved) => {
      saved.runs = [
        ...saved.runs.filter((item) => item.id !== run.id),
        {
          id: run.id,
          builder: roleSpec(run.builder),
          trial: run.trial,
          exit,
          minutes: Math.round((Date.now() - started) / 6_000) / 10,
          finishedAt: new Date().toISOString(),
          suspicious: (built?.evalMs ?? Date.now() - started) > suspiciousMs,
          ...(built?.timedOut ? { timedOut: true } : {}),
          checkout: root,
        },
      ];
    });
    traceReport(run.id);
    const after = readRun(run.id).record;
    const limited = (after?.reviews ?? []).some(
      (review) =>
        review.verdict === "unavailable" && usageLimitPattern.test(JSON.stringify(review)),
    );
    if ((exit && usageLimitPattern.test(tail)) || limited) {
      // A plan limit fails every later Codex call too: stop, and resume with the same command.
      console.error(
        `\n${run.id}: Codex reported a usage limit. Stopping; run the same command again to resume${exit ? " (this run will be redone)" : ""}.`,
      );
      process.exitCode = 3;
      break;
    }
    const spent = billedSoFar().total;
    if (spent > 0) console.log(`Billed so far: $${spent.toFixed(2)}.`);
  }
  if (skipped.length) console.log(`Not started for the spend limit: ${skipped.join(", ")}.`);
  console.log(`\nMatrix saved to ${matrixFile}.`);
}

/**
 * The eval's report times model calls from stream events alone, which counts
 * tool time as model time. run-report reads Eve's traces for the true split.
 */
function traceReport(id: string) {
  const { folder, record, report } = readRun(id);
  const meta = record as (RunRecord & { packId?: string; sessionId?: string }) | undefined;
  if (!meta?.packId || !meta.sessionId || report?.run.timingSource === "eve-traces") return;
  const file = path.join(folder, "report.json");
  const result = spawnSync(
    process.execPath,
    [
      path.join(root, "scripts/run-report.ts"),
      meta.packId,
      "--session",
      meta.sessionId,
      "--out",
      file,
      "--json",
    ],
    { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
  );
  if (result.status) console.warn(`${id}: no trace report; keeping the eval's event timing.`);
}

// board

const dataUrl = (file: string) =>
  `data:image/png;base64,${fs.readFileSync(file).toString("base64")}`;
const escape = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!,
  );

function boardHtml(key: BoardKey, request: string, reference: string | undefined) {
  const entries = key.entries.map(({ id, runId }) => {
    const folder = runDir(runId);
    const contacts = path.join(folder, "contacts.png");
    const stage = path.join(folder, "stage.png");
    return `<section class="entry" id="${id}">
  <h2>${id}</h2>
  <img class="sheet" src="${dataUrl(path.join(folder, "review.png"))}" alt="${id} review sheet">
  ${fs.existsSync(stage) ? `<p class="caption">Beside the pack's Kenney cart, lantern and tree, each at its own scale:</p><img class="stage" src="${dataUrl(stage)}" alt="${id} beside the Kenney models">` : ""}
  ${fs.existsSync(contacts) ? `<details><summary>Close-ups</summary><img class="sheet" src="${dataUrl(contacts)}" alt="${id} close-ups"></details>` : ""}
  <div class="controls">
    <fieldset><legend>Quality</legend>${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="score-${id}" value="${n}">${n}</label>`).join("")}</fieldset>
    ${settings.style ? `<fieldset><legend>Style fit</legend>${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="style-${id}" value="${n}">${n}</label>`).join("")}</fieldset>` : ""}
    <fieldset><legend>Would ship in the pack</legend><label><input type="radio" name="ship-${id}" value="yes">Yes</label><label><input type="radio" name="ship-${id}" value="no">No</label></fieldset>
    <textarea name="notes-${id}" rows="3" placeholder="Notes: what is wrong or right"></textarea>
  </div>
</section>`;
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Blind review: ${escape(subject)} (${key.board})</title>
<style>
  body { font: 15px/1.45 system-ui, sans-serif; margin: 0; background: #f4f3f1; color: #1d1d1f; }
  header { position: sticky; top: 0; z-index: 1; background: #fff; border-bottom: 1px solid #ddd; padding: 12px 24px; display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
  header h1 { font-size: 17px; margin: 0 auto 0 0; }
  main { max-width: 1180px; margin: 0 auto; padding: 24px; }
  .brief { display: grid; grid-template-columns: 1fr 160px; gap: 24px; background: #fff; border-radius: 10px; padding: 16px 20px; }
  .brief img { width: 160px; border-radius: 6px; cursor: zoom-in; }
  .entry { background: #fff; border-radius: 10px; padding: 16px 20px; margin: 24px 0; }
  .entry.done { outline: 2px solid #7bb07b; }
  .entry h2 { margin: 0 0 8px; font-size: 16px; }
  .sheet { width: 100%; border-radius: 6px; cursor: zoom-in; display: block; }
  details { margin-top: 8px; }
  .controls { display: grid; grid-template-columns: auto auto auto 1fr; gap: 16px; margin-top: 12px; align-items: start; }
  .stage { width: 66%; border-radius: 6px; cursor: zoom-in; display: block; }
  .caption { margin: 12px 0 4px; color: #555; }
  fieldset { border: 1px solid #ccc; border-radius: 6px; display: flex; gap: 10px; }
  textarea { width: 100%; box-sizing: border-box; font: inherit; }
  button { font: inherit; padding: 6px 14px; border-radius: 6px; border: 1px solid #888; background: #1d1d1f; color: #fff; cursor: pointer; }
  .zoom { position: fixed; inset: 0; z-index: 2; width: 100vw; height: 100vh; object-fit: contain; background: rgba(0,0,0,.85); cursor: zoom-out; border-radius: 0; }
  ol { margin: 6px 0; padding-left: 20px; }
  #export-text { display: block; width: calc(100% - 48px); margin: 12px 24px; font: 12px monospace; }
</style>
</head>
<body>
<header>
  <h1>Blind review · ${key.entries.length} ${escape(subject)} results</h1>
  <label>Your name <input id="rater" size="12"></label>
  <span id="progress"></span>
  <span id="saved"></span>
  <button id="export" type="button">Copy ratings</button>
</header>
<textarea id="export-text" hidden readonly rows="8"></textarea>
<main>
  <div class="brief">
    <div>
      <p><strong>Request every builder got:</strong> ${escape(request)}</p>
      <p>Results are shuffled and anonymous. Click an image to enlarge it. Rate each on quality:</p>
      <ol>${scoreRubric.map((line) => `<li>${escape(line.slice(2))}</li>`).join("")}</ol>
      ${settings.style ? `<p>Rate style fit separately: does it belong in the same set as the Kenney models it stands beside?</p><ol>${styleRubric.map((line) => `<li>${escape(line.slice(2))}</li>`).join("")}</ol>` : ""}
      <p>"Would ship" means you would put it in the pack as it is. Opened through <code>benchmark board --serve</code>, every change is saved to <code>board/ratings.json</code> as you go. Copy ratings puts them on the clipboard as JSON for <code>benchmark import</code>, and shows them below the header to copy by hand.</p>
    </div>
    ${reference ? `<img src="${dataUrl(reference)}" alt="Reference">` : ""}
  </div>
${entries.join("\n")}
</main>
<script>
const board = ${JSON.stringify({ id: key.board, entries: key.entries.map((entry) => entry.id), style: settings.style })};
const storeKey = "catkit-board-" + board.id;
let saved = {};
try { saved = JSON.parse(localStorage.getItem(storeKey) || "{}"); } catch {}
const ratings = () => board.entries.map((id) => {
  const score = document.querySelector('input[name="score-' + id + '"]:checked');
  const ship = document.querySelector('input[name="ship-' + id + '"]:checked');
  const style = document.querySelector('input[name="style-' + id + '"]:checked');
  return { id, score: score ? Number(score.value) : null, ship: ship ? ship.value === "yes" : null,
    ...(board.style ? { style: style ? Number(style.value) : null } : {}),
    notes: document.querySelector('textarea[name="notes-' + id + '"]').value.trim() };
});
const complete = (rating) => rating.score !== null && rating.ship !== null && (!board.style || rating.style !== null);
function refresh() {
  const all = ratings();
  for (const rating of all)
    document.getElementById(rating.id).classList.toggle("done", complete(rating));
  const done = all.filter(complete).length;
  document.getElementById("progress").textContent = done + " of " + all.length + " rated";
  const state = { rater: document.getElementById("rater").value, ratings: all };
  try { localStorage.setItem(storeKey, JSON.stringify(state)); } catch {}
  // Served by benchmark board --serve, every change is written to ratings.json beside the page.
  if (served && loaded)
    fetch("ratings", { method: "POST", body: JSON.stringify({ board: board.id, rater: state.rater.trim() || "anonymous", savedAt: new Date().toISOString(), ratings: all }) })
      .then((response) => { status(response.ok ? "Saved" : "Not saved"); })
      .catch(() => status("Not saved"));
}
const served = location.protocol.startsWith("http");
let loaded = !served;
const status = (text) => { document.getElementById("saved").textContent = text; };
function apply(state) {
  if (!state) return;
  document.getElementById("rater").value = state.rater || "";
  for (const rating of state.ratings || []) {
    for (const input of document.querySelectorAll('input[name="score-' + rating.id + '"], input[name="ship-' + rating.id + '"], input[name="style-' + rating.id + '"]')) input.checked = false;
    if (rating.style) { const input = document.querySelector('input[name="style-' + rating.id + '"][value="' + rating.style + '"]'); if (input) input.checked = true; }
    if (rating.score) { const input = document.querySelector('input[name="score-' + rating.id + '"][value="' + rating.score + '"]'); if (input) input.checked = true; }
    if (rating.ship !== null && rating.ship !== undefined) { const input = document.querySelector('input[name="ship-' + rating.id + '"][value="' + (rating.ship ? "yes" : "no") + '"]'); if (input) input.checked = true; }
    const notes = document.querySelector('textarea[name="notes-' + rating.id + '"]'); if (notes) notes.value = rating.notes || "";
  }
}
apply(saved);
document.addEventListener("input", refresh);
document.addEventListener("click", (event) => {
  if (event.target.tagName === "IMG") event.target.classList.toggle("zoom");
});
document.getElementById("export").addEventListener("click", async (event) => {
  event.preventDefault();
  const rater = document.getElementById("rater").value.trim() || "anonymous";
  const text = JSON.stringify({ board: board.id, rater, exportedAt: new Date().toISOString(), ratings: ratings() }, null, 2);
  let copied = false;
  try { await navigator.clipboard.writeText(text); copied = true; } catch {}
  const box = document.getElementById("export-text");
  box.value = text; box.hidden = false; box.select();
  status(copied ? "Copied to clipboard" : "Select the text below and copy it");
});
// The saved file wins over this browser's copy, which may not survive a reload.
if (served)
  fetch("ratings")
    .then((response) => (response.ok ? response.json() : null))
    .then((state) => { if (state && state.board === board.id) apply(state); })
    .catch(() => {})
    .finally(() => { loaded = true; refresh(); });
refresh();
</script>
</body>
</html>
`;
}

function board() {
  const matrix = readJson<Matrix>(matrixFile);
  const ready = matrix.runs.filter((run) => readRun(run.id).sheet).map((run) => run.id);
  if (!ready.length) throw new Error("No finished runs with a review sheet yet.");
  // The same runs keep their key, so ratings already given still match.
  const existing = fs.existsSync(keyFile) ? readJson<BoardKey>(keyFile) : undefined;
  const same =
    existing &&
    existing.entries.length === ready.length &&
    existing.entries.every((entry) => ready.includes(entry.runId));
  const key: BoardKey = same
    ? existing
    : {
        board: `${subject}-${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(2).toString("hex")}`,
        createdAt: new Date().toISOString(),
        entries: blindEntries(ready, Math.random, settings.prefix),
      };
  // The key, not the board, says which builds ran suspiciously long.
  for (const entry of key.entries) {
    const run = matrix.runs.find((item) => item.id === entry.runId);
    if (run?.suspicious) entry.suspicious = true;
    else delete entry.suspicious;
  }
  writeJson(keyFile, key);
  const first = readRun(ready[0]!).record!;
  // Raters compare with the reference every builder got.
  const reference = path.join(dir, "board", "reference.png");
  if (settings.reference) fs.copyFileSync(path.join(root, settings.reference.file), reference);
  const file = path.join(dir, "board", "index.html");
  fs.writeFileSync(
    file,
    boardHtml(key, first.request, fs.existsSync(reference) ? reference : undefined),
  );
  console.log(
    `${same ? "Updated" : "New"} board ${key.board} with ${key.entries.length} entries: ${file}\nThe key is in ${keyFile}; keep it from the raters.`,
  );
}

/**
 * Serves the existing board on 127.0.0.1 without regenerating it, saving every
 * rating change to board/ratings.json, which benchmark import reads.
 */
function serveBoard(port: number) {
  const key = readJson<BoardKey>(keyFile);
  const page = path.join(dir, "board", "index.html");
  const ratingsFile = path.join(dir, "board", "ratings.json");
  if (!fs.existsSync(page)) throw new Error("No board yet: run benchmark board first.");
  http
    .createServer((request, response) => {
      const url = request.url?.replace(/\?.*$/, "");
      if (request.method === "POST" && url === "/ratings") {
        let body = "";
        request.on("data", (chunk: Buffer) => {
          body += chunk.toString();
          if (body.length > 1_000_000) request.destroy();
        });
        request.on("end", () => {
          try {
            const data = JSON.parse(body) as Record<string, unknown>;
            // Rejects ratings for another board or entries this board does not have.
            parseBoardExport(data, key);
            const temporary = `${ratingsFile}.tmp`;
            fs.writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`);
            fs.renameSync(temporary, ratingsFile);
            response.writeHead(204).end();
          } catch {
            response.writeHead(400).end();
          }
        });
        return;
      }
      if (request.method === "GET" && url === "/ratings") {
        if (!fs.existsSync(ratingsFile)) return void response.writeHead(404).end();
        response.writeHead(200, { "content-type": "application/json" });
        fs.createReadStream(ratingsFile).pipe(response);
        return;
      }
      if (request.method === "GET" && (url === "/" || url === "/index.html")) {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        fs.createReadStream(page).pipe(response);
        return;
      }
      response.writeHead(404).end();
    })
    .listen(port, "127.0.0.1", () =>
      console.log(`Board ${key.board}: http://127.0.0.1:${port}/ (ratings save to ${ratingsFile})`),
    );
}

// import

/** Rotates every base colour's channels (pink becomes mint), keeping the geometry. */
const recolour = `
import numpy as np
def swap(c):
    return (c[2], c[0], c[1], c[3])
done = set()
for mat in bpy.data.materials:
    mat.diffuse_color = swap(mat.diffuse_color)
    if not mat.use_nodes:
        continue
    for node in mat.node_tree.nodes:
        if node.type == "BSDF_PRINCIPLED":
            base = node.inputs["Base Color"]
            if not base.is_linked:
                base.default_value = swap(base.default_value)
            for link in base.links:
                image = getattr(link.from_node, "image", None)
                if image and image.name not in done:
                    done.add(image.name)
                    pixels = np.empty(len(image.pixels), dtype=np.float32)
                    image.pixels.foreach_get(pixels)
                    pixels = pixels.reshape(-1, 4)
                    pixels[:, :3] = pixels[:, [2, 0, 1]]
                    image.pixels.foreach_set(pixels.ravel())
                    image.update()
        elif node.type == "RGB":
            node.outputs[0].default_value = swap(node.outputs[0].default_value)
for obj in catkit_scene.objects:
    if obj.type == "MESH":
        for attribute in obj.data.color_attributes:
            colours = np.empty(len(attribute.data) * 4, dtype=np.float32)
            attribute.data.foreach_get("color", colours)
            colours = colours.reshape(-1, 4)
            colours[:, :3] = colours[:, [2, 0, 1]]
            attribute.data.foreach_set("color", colours.ravel())
`;

async function renderCase(model: Buffer, folder: string) {
  const sheets = [];
  for (const view of ["review", "contacts"] as const) {
    const render = await renderBlenderPreview({ model, userPrompt: "Benchmark twin", view });
    fs.writeFileSync(path.join(folder, `${view}.png`), Buffer.from(render.previewBase64, "base64"));
    sheets.push(render);
  }
  return sheets[1]!.contactLayout?.panels.map(({ kind, parts }) => ({ kind, parts })) ?? [];
}

/**
 * Every board entry as an eval:review case, before anyone rates it, so reviewers
 * can run while the human rates; import adds the expected verdicts later.
 * --twins adds each result recoloured. Cases already written are kept.
 */
async function writeCases() {
  if (settings.style) return writeStyleCases();
  const key = readJson<BoardKey>(keyFile);
  const casesDir = path.join(dir, "cases");
  const reference = path.join(dir, "board", "reference.png");
  for (const entry of key.entries) {
    const { folder, record } = readRun(entry.runId);
    const glb = fs.readFileSync(path.join(folder, `${subject}.glb`));
    const geometry = crypto.createHash("sha256").update(glb).digest("hex").slice(0, 16);
    const write = (name: string, brief: string, contacts: RunRecord["contacts"]) => {
      const target = path.join(casesDir, name);
      fs.mkdirSync(target, { recursive: true });
      if (fs.existsSync(reference)) fs.copyFileSync(reference, path.join(target, "reference.png"));
      const data: ReviewCase = {
        mode: "ready",
        name: settings.name,
        // Every case gets the request itself, so only the geometry differs between them.
        brief,
        styleNotes: "",
        measurements: {
          triangles: record!.triangles ?? 0,
          materials: record!.materials ?? 0,
          size: (record!.size ?? []).map((value) => Number(value.toFixed(3))),
        },
        renders: ["review.png", "contacts.png"],
        contacts: contacts ?? [],
        references: fs.existsSync(reference)
          ? [
              {
                scope: "Pack style",
                name: settings.reference?.name ?? "Reference",
                note: "",
                file: "reference.png",
              },
            ]
          : [],
        geometry,
        source: `Blind board ${key.board}, entry ${entry.id}.`,
      };
      writeJson(path.join(target, "case.json"), data);
      return target;
    };
    const target = path.join(casesDir, entry.id);
    if (!fs.existsSync(path.join(target, "case.json"))) {
      write(entry.id, record!.request, record!.contacts);
      for (const view of ["review", "contacts"])
        fs.copyFileSync(path.join(folder, `${view}.png`), path.join(target, `${view}.png`));
    }
    const twin = path.join(casesDir, `${entry.id}-mint`);
    if (!values.twins || fs.existsSync(path.join(twin, "case.json"))) continue;
    // The same geometry in another colourway should get the same verdict.
    fs.mkdirSync(twin, { recursive: true });
    const recoloured = await runBlenderJob({
      input: glb,
      code: recolour,
      userPrompt: "Recolour a benchmark result",
      exportModel: true,
    });
    const contacts = await renderCase(recoloured.model!, twin);
    if (
      fs
        .readFileSync(path.join(twin, "review.png"))
        .equals(fs.readFileSync(path.join(target, "review.png")))
    ) {
      fs.rmSync(twin, { recursive: true });
      console.log(`${entry.id}: recolouring changed nothing; no twin.`);
      continue;
    }
    write(
      `${entry.id}-mint`,
      record!.request.replace(
        /pastel pink colou?r/i,
        "pastel mint green colour (the concept shows the pink colourway of the same piece)",
      ),
      contacts,
    );
  }
  console.log(`Reviewer cases in ${casesDir}.`);
}

/** Every view the reviewer's view_model can ask for, as CatKit's preview names them. */
const cachedViews = [
  "review",
  "contacts",
  "wireframe",
  "front",
  "side",
  "back",
  "top",
  "perspective",
] as const;

/**
 * Style cases review a result in a pack of its own, beside the Kenney models it
 * should match, so the pack index and view_model work as in the app without any
 * other builder's result in sight. Every view of every model is rendered into
 * CatKit's review-render cache first, so reviewing needs no Blender.
 */
async function writeStyleCases() {
  const casesDir = path.join(dir, "cases");
  const fixtureRoot = path.join(root, "fixtures");
  const samples = ["tree.glb", "cart.glb", "lantern.glb", "rock-large.glb"] as const;
  // Each Kenney model's views, rendered once for every case.
  const kenneyDir = path.join(dir, "kenney-views");
  for (const file of samples)
    for (const view of cachedViews) {
      const target = path.join(kenneyDir, file.replace(/\.glb$/, ""), `${view}.png`);
      if (fs.existsSync(target)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const render = await renderBlenderPreview({
        model: fs.readFileSync(path.join(fixtureRoot, file)),
        userPrompt: "Kenney style model view for benchmark review packs",
        view,
      });
      fs.writeFileSync(target, Buffer.from(render.previewBase64, "base64"));
    }
  if (!fs.existsSync(keyFile)) {
    console.log(
      `Kenney views rendered to ${kenneyDir}; run board, then cases again for the results.`,
    );
    return;
  }
  const key = readJson<BoardKey>(keyFile);
  const names = samples.map((file) => sampleFixtures.find((item) => item.file === file)!.name);
  const styleNotes = `Style reference: the Kenney Fantasy Town Kit models in this pack (${names.join(", ")}). New models belong in the same set: match their proportions, bevels, flat-shaded faces and palette.`;
  for (const entry of key.entries) {
    const target = path.join(casesDir, entry.id);
    if (fs.existsSync(path.join(target, "case.json"))) continue;
    const { folder, record } = readRun(entry.runId);
    const glb = fs.readFileSync(path.join(folder, `${subject}.glb`));
    const pack = createPack(`Benchmark review ${key.board} ${entry.id}`);
    updatePack(pack.id, { styleNotes });
    const cache = (modelId: string, view: string, png: Buffer) => {
      const model = getPack(pack.id).models.find((item) => item.id === modelId)!;
      saveReviewRender(pack.id, modelId, model.selectedRevisionId!, view, png.toString("base64"));
    };
    for (const file of samples) {
      const model = addFixture(pack.id, file, fixtureRoot).models.at(-1)!;
      updateModel(pack.id, model.id, {
        brief: "Kenney Fantasy Town Kit model (CC0): part of this pack's style reference.",
      });
      for (const view of cachedViews)
        cache(
          model.id,
          view,
          fs.readFileSync(path.join(kenneyDir, file.replace(/\.glb$/, ""), `${view}.png`)),
        );
    }
    const model = importModel(pack.id, null, settings.name, glb.toString("base64")).models.at(-1)!;
    updateModel(pack.id, model.id, { brief: record!.request, status: "in-progress" });
    fs.mkdirSync(target, { recursive: true });
    for (const view of cachedViews) {
      const saved = path.join(folder, `${view}.png`);
      const png = fs.existsSync(saved)
        ? fs.readFileSync(saved)
        : Buffer.from(
            (
              await renderBlenderPreview({
                model: glb,
                userPrompt: `Benchmark review view of ${entry.id}`,
                view,
              })
            ).previewBase64,
            "base64",
          );
      cache(model.id, view, png);
      if (view === "review" || view === "contacts")
        fs.writeFileSync(path.join(target, `${view}.png`), png);
    }
    if (fs.existsSync(path.join(folder, "stage.png")))
      fs.copyFileSync(path.join(folder, "stage.png"), path.join(target, "stage.png"));
    const data: ReviewCase = {
      mode: "ready",
      name: settings.name,
      brief: record!.request,
      styleNotes,
      measurements: {
        triangles: record!.triangles ?? 0,
        materials: record!.materials ?? 0,
        size: (record!.size ?? []).map((value) => Number(value.toFixed(3))),
      },
      renders: ["review.png", "contacts.png"],
      contacts: record!.contacts ?? [],
      references: [],
      pack: { packId: pack.id, modelId: model.id },
      ...(fs.existsSync(path.join(target, "stage.png")) ? { stage: "stage.png" } : {}),
      geometry: crypto.createHash("sha256").update(glb).digest("hex").slice(0, 16),
      source: `Blind board ${key.board}, entry ${entry.id}.`,
    };
    writeJson(path.join(target, "case.json"), data);
    console.log(`${entry.id}: case and review pack ${pack.id} written.`);
  }
  console.log(`Reviewer cases in ${casesDir}.`);
}

/** A case's board entry: K03 for K03 and its twin K03-mint. */
const entryOf = (name: string) => name.replace(/-mint$/, "");

/** Reads ratings back and gives every case its expected verdict and the human score. */
async function importRatings(files: string[]) {
  // Without files, the ratings the served board saved.
  if (!files.length) files = [path.join(dir, "board", "ratings.json")];
  for (const file of files)
    if (!fs.existsSync(path.resolve(base, file))) throw new Error(`No ratings at ${file}.`);
  const key = readJson<BoardKey>(keyFile);
  const exports = files.map((file) => parseBoardExport(readJson(path.resolve(base, file)), key));
  const ratings = mergeRatings(exports, key);
  writeJson(path.join(dir, "human.json"), {
    board: key.board,
    raters: exports.map((item) => item.rater),
    ratings,
  });
  const unrated = ratings.filter((rating) => rating.ship === null).map((rating) => rating.id);
  console.log(
    `Read ${exports.length} export(s): ${ratings.length - unrated.length} of ${ratings.length} entries have a ship call.${unrated.length ? ` No verdict for ${unrated.join(", ")}.` : ""}`,
  );
  const casesDir = path.join(dir, "cases");
  if (!fs.existsSync(casesDir)) await writeCases();
  for (const name of fs.readdirSync(casesDir)) {
    const file = path.join(casesDir, name, "case.json");
    const rating = ratings.find((item) => item.id === entryOf(name));
    if (!fs.existsSync(file) || !rating) continue;
    const { expect: _expect, human: _human, ...data } = readJson<ReviewCase>(file);
    const verdict = expectedVerdict(rating);
    writeJson(file, {
      ...data,
      ...(verdict ? { expect: { verdict } } : {}),
      human: { score: rating.score, notes: rating.notes },
      source: `Blind board ${key.board}, entry ${rating.id}, rated by ${rating.raters.join(", ")}.`,
    });
  }
  console.log(`Expected verdicts written to the cases in ${casesDir}.`);
}

// report

type ReviewFile = {
  /** The file's name in reviews/. */
  name: string;
  mode: "verdict" | "panel";
  runs: number;
  reviewers: string[];
  cases: CaseTruth[];
  results: ReviewResult[];
};

const label = (spec: string) => {
  const [model, effort] = spec.split(":");
  return `${conductorModelLabel(model!)}${effort ? ` (${effort})` : ""}`;
};
const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;

function profileOf(report: RunReport): TokenProfile {
  return {
    inputTokens: report.tokens.input,
    outputTokens: report.tokens.output,
    cacheReadTokens: report.tokens.cacheRead,
    cacheWriteTokens: report.tokens.cacheWrite,
    longShare: report.steps ? report.cost.longPromptSteps / report.steps : 0,
  };
}

function report() {
  if (!values.out) throw new Error("Pass --out <evaluation folder>.");
  const out = path.resolve(base, values.out);
  const images = path.join(out, "results");
  fs.mkdirSync(images, { recursive: true });
  const matrix = readJson<Matrix>(matrixFile);
  const key = fs.existsSync(keyFile) ? readJson<BoardKey>(keyFile) : undefined;
  const human = fs.existsSync(path.join(dir, "human.json"))
    ? readJson<{ raters: string[]; ratings: HumanRating[] }>(path.join(dir, "human.json"))
    : undefined;
  const humanFor = (runId: string) => human?.ratings.find((rating) => rating.runId === runId);
  const reviewsDir = path.join(dir, "reviews");
  const reviewFiles = fs.existsSync(reviewsDir)
    ? fs
        .readdirSync(reviewsDir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => ({ ...readJson<ReviewFile>(path.join(reviewsDir, name)), name }))
    : [];
  // Saved answers are scored against today's ratings, so reviewers can run before the human rates.
  const truthOf = (item: CaseTruth): CaseTruth => {
    const rating = human?.ratings.find((entry) => entry.id === entryOf(item.case));
    const verdict = rating && expectedVerdict(rating);
    return {
      case: item.case,
      ...(item.geometry ? { geometry: item.geometry } : {}),
      ...(verdict ? { verdict } : {}),
      ...(rating ? { score: rating.score } : {}),
      ...(rating && settings.style ? { style: rating.style } : {}),
    };
  };
  const merged = (mode: ReviewFile["mode"]) => {
    const files = reviewFiles.filter((file) => file.mode === mode);
    const cases = new Map(
      files.flatMap((file) => file.cases).map((item) => [item.case, truthOf(item)]),
    );
    const results = files.flatMap((file) => file.results);
    return { results, stats: reviewerStats(results, [...cases.values()]), files };
  };
  const verdicts = merged("verdict");
  const panel = merged("panel");
  // The panel's mean score per run, over every reviewer, for comparison with the human's.
  const runOfCase = (name: string) => key?.entries.find((entry) => entry.id === name)?.runId;
  const panelFor = (runId: string) => {
    const scores = panel.results.flatMap((result) =>
      runOfCase(result.case) === runId && result.score ? [result.score] : [],
    );
    return scores.length ? mean(scores) : undefined;
  };
  const panelStyleFor = (runId: string) => {
    const styles = panel.results.flatMap((result) =>
      runOfCase(result.case) === runId && result.style ? [result.style] : [],
    );
    return styles.length ? mean(styles) : undefined;
  };
  const suspiciousMs = Number(values["suspicious-minutes"]) * 60_000;

  const order = new Map(matrix.builders.map((builder, index) => [builder, index]));
  const runs = [...matrix.runs]
    .sort((a, b) => (order.get(a.builder) ?? 0) - (order.get(b.builder) ?? 0) || a.trial - b.trial)
    .map((entry) => {
      const { record, report, sheet } = readRun(entry.id);
      if (sheet) smallSheet(sheet, path.join(images, `${entry.id}.png`));
      const stage = path.join(runDir(entry.id), "stage.png");
      if (fs.existsSync(stage))
        smallSheet(stage, path.join(images, `${entry.id}-stage.png`), "512x512");
      return {
        entry,
        record,
        report,
        sheet,
        staged: fs.existsSync(stage),
        human: humanFor(entry.id),
        panel: panelFor(entry.id),
        panelStyle: panelStyleFor(entry.id),
        // Over the threshold, timed out or not, the run is worth a look.
        suspicious: Boolean(entry.suspicious) || (record?.evalMs ?? 0) > suspiciousMs,
      };
    });
  const runRows = runs.map(
    ({ entry, record, report: r, human: h, panel: p, panelStyle, suspicious }) => {
      const reviews = record?.reviews ?? [];
      // Judged verdicts by outcome; carried-over ones repeat an earlier verdict without a judge call.
      const judged = reviews.filter((item) => !item.carriedOver);
      const count = (verdict: string) => judged.filter((item) => item.verdict === verdict).length;
      const carried = reviews.length - judged.length;
      return [
        label(entry.builder),
        entry.trial,
        record
          ? `${record.status}${record.timedOut ? " (timed out)" : ""}${record.error ? " (session failed)" : ""}${suspicious ? " · suspicious" : ""}`
          : `failed (exit ${entry.exit})`,
        `${count("ready")} / ${count("revise")} / ${carried}${count("unavailable") ? ` (${count("unavailable")} unavailable)` : ""}`,
        r ? minutes(r.time.wallMs) : "–",
        r ? `${seconds(r.time.modelMs)} / ${seconds(r.time.toolMs)}` : "–",
        r?.steps ?? "–",
        r ? `${Math.round(r.tokens.input / 1000)}K / ${Math.round(r.tokens.output / 1000)}K` : "–",
        r ? usd(r.cost.totalUsd) : "–",
        r ? usd(r.cost.apiEquivalentUsd) : "–",
        record?.triangles ?? "–",
        h?.score?.toFixed(1) ?? "–",
        ...(settings.style ? [h?.style?.toFixed(1) ?? "–"] : []),
        h ? (h.ship === null ? "split" : h.ship ? "yes" : "no") : "–",
        p?.toFixed(1) ?? "–",
        ...(settings.style ? [panelStyle?.toFixed(1) ?? "–"] : []),
      ];
    },
  );
  // Builders ranked by mean human score, then by API-equivalent cost.
  const byBuilder = matrix.builders.map((builder) => {
    const mine = runs.filter((run) => run.entry.builder === builder);
    const scored = mine.flatMap((run) => (run.human?.score ? [run.human.score] : []));
    const styled = mine.flatMap((run) => (run.human?.style ? [run.human.style] : []));
    const shipped = mine.filter((run) => run.human?.ship).length;
    const reports = mine.flatMap((run) => (run.report ? [run.report] : []));
    const avg = (pick: (r: RunReport) => number) =>
      reports.length ? mean(reports.map(pick)) : undefined;
    return {
      builder,
      runs: mine.length,
      ready: mine.filter((run) => run.record?.status === "ready").length,
      score: scored.length ? mean(scored) : undefined,
      style: styled.length ? mean(styled) : undefined,
      suspicious: mine.filter((run) => run.suspicious).length,
      ship: human ? shipped / Math.max(1, mine.length) : undefined,
      wallMs: avg((r) => r.time.wallMs),
      billed: avg((r) => r.cost.totalUsd),
      api: avg((r) => r.cost.apiEquivalentUsd),
    };
  });
  byBuilder.sort(
    (a, b) => (b.score ?? -1) - (a.score ?? -1) || (a.api ?? Infinity) - (b.api ?? Infinity),
  );

  // The full matrix, priced from what the measured runs used.
  const fullTrials = Number(values["full-trials"]);
  const fullRuns = Number(values["full-runs"]);
  const measures = runs.flatMap(({ entry, report: r }) =>
    r
      ? [
          {
            model: parseRole(entry.builder).model,
            wallMs: r.time.wallMs,
            billedUsd: r.cost.totalUsd,
            apiUsd: r.cost.apiEquivalentUsd,
            profile: profileOf(r),
          },
        ]
      : [],
  );
  const models = conductorModels.map((item) => item.id as string);
  const buildEstimate = measures.length ? estimateRuns(measures, models, fullTrials) : [];
  const fullCases = models.length * fullTrials * 2;
  const callsPerReviewer = fullCases * fullRuns + models.length * fullTrials;
  const reviewProfiles = verdicts.stats.flatMap((row) =>
    row.tokensPerCall
      ? [{ ...row.tokensPerCall, longShare: 0, reviewer: row.reviewer, ms: row.medianMs }]
      : [],
  );
  const reviewEstimate = models.map((model) => {
    const own = reviewProfiles.find((item) => parseRole(item.reviewer).model === model);
    const prices = (own ? [own] : reviewProfiles).flatMap((profile) => {
      const price = profileUsd(model, profile);
      return price === undefined ? [] : [price * callsPerReviewer];
    });
    const times = (own ? [own] : reviewProfiles).flatMap((item) => (item.ms ? [item.ms] : []));
    return {
      model,
      measured: Boolean(own),
      usd: prices.length ? { low: Math.min(...prices), high: Math.max(...prices) } : null,
      minutes: times.length
        ? {
            low: (Math.min(...times) * callsPerReviewer) / 60_000,
            high: (Math.max(...times) * callsPerReviewer) / 60_000,
          }
        : null,
    };
  });
  const range = (value: { low: number; high: number } | null, format: (n: number) => string) =>
    !value
      ? "–"
      : Math.abs(value.high - value.low) < 1e-9
        ? format(value.low)
        : `${format(value.low)}–${format(value.high)}`;
  const plan = (model: string) => /^(gpt-|opencode-go)/.test(model);

  const presets = recommend(byBuilder, verdicts.stats, Boolean(human), fullTrials);
  const notesFile = path.join(dir, "notes.md");
  const lines = [
    settings.style
      ? `# Well benchmark: still life and style adherence (${new Date().toISOString().slice(0, 10)})`
      : `# Knight benchmark: builders and reviewers (${new Date().toISOString().slice(0, 10)})`,
    "",
    settings.style
      ? `Which chat models build a still-life prop that belongs in an existing set, and which judge that well. Every builder got the same request in a fresh pack holding four Kenney Fantasy Town models as the only style reference, with the same reviewer (${label(matrix.reviewer)}), so only the builder varies. A human then rated every result blind, for quality and for style fit; those ratings are the truth the reviewers are measured against.`
      : `Which chat models build CatKit assets well, and which judge them well. Every builder got the same request in a fresh pack with the same concept reference and the same reviewer (${label(matrix.reviewer)}), so only the builder varies. A human then rated every result blind; those ratings are the truth the reviewers are measured against, since no model is trusted to judge the best builders.`,
    "",
    "## Method",
    "",
    settings.style
      ? `- **Subject:** the request below, in a pack holding the bundled Kenney Fantasy Town CC0 models (tree, cart, lantern, large rock), which the pack style names as the style reference. There is no concept image, paid concept images are declined, and no well is among the asset studies, so the style can only come from the Kenney models.`
      : `- **Subject:** the request below, with the knight concept (\`references/chess-knight-concept.png\`) added as a pack reference first. Paid concept images are rejected, so every builder works from the same reference.`,
    `  > ${runs.find((run) => run.record)?.record?.request ?? "(no runs yet)"}`,
    `- **Builds:** \`benchmark build\` runs the \`model-benchmark\` eval once per builder and trial against a headless dev CatKit with its own Blender. Each run is one request plus at most one automatic follow-up, like the chat's. Builders use their provider's recommended effort (high for Codex and Claude).`,
    `- **Per run:** the selected GLB, its review sheet and close-ups${settings.style ? ", a render of it staged beside the Kenney cart, lantern and tree at their own scale on a ground plane" : ""}, final status, every review the builder got and the run report (time split, steps, tokens, billed and API-equivalent cost), in \`.catkit-data/benchmarks/${subject}/runs/\`.`,
    ...(settings.style
      ? [
          `- **Time limits:** a build is cancelled after ${values["build-minutes"]} minutes of wall time (\`--build-minutes\`) and kept as timed out with whatever revision it had selected, and not retried. A build that runs past ${values["suspicious-minutes"]} minutes (\`--suspicious-minutes\`), timed out or not, is flagged suspicious: on the knight the slow runs were the ones stumbling. The flag is in this report and the board's key, never on the blind board. Each reviewer call is abandoned after ${values["call-minutes"]} minutes (\`eval:review --call-minutes\`) and counted as an error, not a verdict.`,
          '- **Codex tier:** Codex ran on the default service tier. The ChatGPT Codex backend rejects `serviceTier: "fast"` (`400 Unsupported service_tier: fast`) and accepts `priority` and `ultrafast` but serves them as `default`, so there is no faster tier to use.',
        ]
      : []),
    `- **Human rating:** \`benchmark board\` writes a self-contained HTML page of the review sheets, shuffled under anonymous IDs. Raters score each 1–5 and say whether it would ship in the pack:`,
    ...scoreRubric.map((line) => `  ${line.slice(0, 1)}. ${line.slice(2)}`),
    ...(settings.style
      ? [
          "  Beside the review sheet each entry shows the staged render, and raters also score style fit:",
          ...styleRubric.map((line) => `  ${line.slice(0, 1)}. ${line.slice(2)}`),
        ]
      : []),
    settings.style
      ? `- **Reviewer cases:** \`benchmark cases\` turns each result into an \`eval:review\` case with its own review pack: the four Kenney models and that well, so the reviewer gets the pack index and can open the Kenney models with \`view_model\` as in the app, without seeing other builders' wells. Every view is rendered into the pack's review cache first. No colour twins: colour is part of the style. The panel also sees the staged render and scores style fit. \`benchmark import\` later adds the human's ship call as the expected verdict (ship = ready), and the report scores the saved answers against it.`
      : `- **Reviewer cases:** \`benchmark cases --twins\` turns each result into an \`eval:review\` case: the request as brief, the renders and the reference. A mint twin of each (the same geometry in another colourway) tests whether a verdict depends on colour. \`benchmark import\` later adds the human's ship call as the expected verdict (ship = ready), and the report scores the saved answers against it.`,
    `- **Reviewer runs:** \`eval:review --cases … --reviewer … --runs N\` asks every reviewer for a verdict on every case N times, and \`--panel\` for a 1–5 score and ship call on the human's scale.`,
    "",
    "## Builders",
    "",
    human ? `Rated by ${human.raters.join(", ")}.` : "No human ratings imported yet.",
    "",
    table(
      [
        "Builder",
        "Trial",
        "Status",
        "Reviews ready / revise / carried over",
        "Wall",
        "Model / tools",
        "Steps",
        "Tokens in / out",
        "Billed",
        "API-equivalent",
        "Triangles",
        "Human score",
        ...(settings.style ? ["Human style"] : []),
        "Ship",
        "Panel score",
        ...(settings.style ? ["Panel style"] : []),
      ],
      runRows,
    ),
    "",
    "Ranked by mean human score, then API-equivalent cost per run:",
    "",
    table(
      [
        "Rank",
        "Builder",
        "Runs",
        "Ready",
        "Human score",
        ...(settings.style ? ["Human style"] : []),
        "Would ship",
        "Suspicious",
        "Wall per run",
        "Billed per run",
        "API-equivalent per run",
      ],
      byBuilder.map((row, index) => [
        index + 1,
        label(row.builder),
        row.runs,
        row.ready,
        row.score?.toFixed(2) ?? "–",
        ...(settings.style ? [row.style?.toFixed(2) ?? "–"] : []),
        percent(row.ship),
        row.suspicious,
        row.wallMs ? minutes(row.wallMs) : "–",
        usd(row.billed),
        usd(row.api),
      ]),
    ),
    "",
    ...runs.flatMap(({ entry, sheet }) =>
      sheet
        ? [
            `**${label(entry.builder)}, trial ${entry.trial}**`,
            "",
            `![${entry.id}](results/${entry.id}.png)${fs.existsSync(path.join(images, `${entry.id}-stage.png`)) ? ` ![${entry.id} staged](results/${entry.id}-stage.png)` : ""}`,
            "",
          ]
        : [],
    ),
    "## Reviewers",
    "",
    verdicts.results.length
      ? `${verdicts.files.map((file) => `${file.reviewers.length} reviewer(s) × ${file.cases.length} cases × ${file.runs} runs`).join("; ")}. Agreement is with the human ship call; a false pass approves a result the human failed, the costly mistake. Repeat consistency is the share of cases where every run agreed${settings.twins ? "; same-geometry consistency the share of results whose colourway twin got the same majority verdict" : ""}.${settings.style ? " Each review ran in the result's own review pack, so the reviewer could open the Kenney models; Opened is the mean number of models it opened per review." : ""}`
      : "No reviewer runs yet.",
    "",
    ...(verdicts.results.length
      ? [
          table(
            [
              "Reviewer",
              "Calls",
              "Errors",
              "Ready rate",
              "Agreement",
              "False passes",
              "False fails",
              "Repeat consistency",
              ...(settings.twins ? ["Same-geometry consistency"] : []),
              ...(settings.style ? ["Opened"] : []),
              "Median time",
              "Billed",
              "API-equivalent",
            ],
            verdicts.stats.map(statRow),
          ),
          "",
        ]
      : []),
    ...(panel.results.length
      ? [
          "LLM panel: each reviewer's 1–5 score of each result, against the human's.",
          "",
          table(
            [
              "Reviewer",
              "Calls",
              "Mean score",
              "Mean abs. error vs human",
              "Rank correlation",
              "Ship agreement",
              ...(settings.style
                ? ["Mean style", "Style abs. error", "Style rank correlation"]
                : []),
              "Median time",
              "API-equivalent",
            ],
            panel.stats.map((row) => [
              label(row.reviewer),
              row.calls,
              row.panel?.meanScore.toFixed(2) ?? "–",
              row.panel?.mae?.toFixed(2) ?? "–",
              row.panel?.spearman?.toFixed(2) ?? "–",
              percent(row.panel?.shipAgreement),
              ...(settings.style
                ? [
                    row.panel?.meanStyle?.toFixed(2) ?? "–",
                    row.panel?.styleMae?.toFixed(2) ?? "–",
                    row.panel?.styleSpearman?.toFixed(2) ?? "–",
                  ]
                : []),
              row.medianMs ? `${(row.medianMs / 1000).toFixed(1)} s` : "–",
              usd(row.apiUsd),
            ]),
          ),
          "",
        ]
      : []),
    "## Spend",
    "",
    spendSummary(runs, [...verdicts.results, ...panel.results]),
    "",
    ...(values.estimate
      ? [
          "## Full matrix estimate",
          "",
          `Every chat model building ${fullTrials} knights, then every model reviewing all ${fullCases} cases (each knight and its twin) ${fullRuns} times plus one panel score per knight: ${callsPerReviewer} calls per reviewer. Costs are for all of a model's builds or review calls. Measured models use their own mean; the others price each measured run's tokens at their rates, which is only a bound: stronger models usually take fewer steps but think longer. Codex and OpenCode Go are plan-billed (API-equivalent shown for Codex; OpenCode Go has no published price).`,
          "",
          table(
            ["Model", "Build cost", "Build time", "Review cost", "Review time"],
            models.map((model) => {
              const builds = buildEstimate.find((row) => row.model === model);
              const reviews = reviewEstimate.find((row) => row.model === model)!;
              const cost = (value: { low: number; high: number } | null, measured?: boolean) => {
                const tags = [plan(model) && "plan", measured && "measured"].filter(Boolean);
                const tagged = tags.length ? ` (${tags.join(", ")})` : "";
                return value
                  ? `${range(value, (n) => usd(n))}${tagged}`
                  : plan(model)
                    ? "plan"
                    : "–";
              };
              return [
                conductorModelLabel(model),
                cost(builds?.usd ?? null, builds?.measured),
                builds ? range(builds.minutes, (n) => `${Math.round(n)} min`) : "–",
                cost(reviews.usd, reviews.measured),
                range(reviews.minutes, (n) => `${Math.round(n)} min`),
              ];
            }),
          ),
          "",
          totals(buildEstimate, reviewEstimate, plan),
          "",
        ]
      : []),
    "## Recommended presets",
    "",
    presets,
    "",
    ...(fs.existsSync(notesFile) ? [fs.readFileSync(notesFile, "utf8").trim(), ""] : []),
    "## Reproduce",
    "",
    "```sh",
    `pnpm benchmark build --builders ${matrix.builders.map((builder) => `${builder}@${Math.max(...matrix.runs.filter((run) => run.builder === builder).map((run) => run.trial), 1)}`).join(",")} --reviewer ${matrix.reviewer} --spend-limit <usd>`,
    "pnpm benchmark board",
    "pnpm benchmark board --serve   # rate at http://127.0.0.1:8765/",
    "pnpm benchmark cases --twins",
    ...reviewFiles.map(
      (file) =>
        `pnpm eval:review --cases .catkit-data/benchmarks/${subject}/cases --reviewer ${file.reviewers.join(",")} ${file.mode === "panel" ? "--panel" : `--runs ${file.runs}`} --concurrency 4 --json .catkit-data/benchmarks/${subject}/reviews/${file.name}${file.mode === "panel" ? ` ${[...new Set(file.cases.map((item) => item.case))].join(" ")}` : ""}`,
    ),
    "pnpm benchmark import   # reads board/ratings.json",
    `pnpm benchmark report --out <folder>`,
    "```",
    "",
  ];
  fs.writeFileSync(path.join(out, "README.md"), lines.join("\n"));
  writeJson(path.join(out, "results.json"), {
    matrix,
    runs: runs.map(({ entry, record, report: r, human: h, panel: p, panelStyle, suspicious }) => ({
      ...entry,
      status: record?.status,
      timedOut: Boolean(record?.timedOut),
      suspicious,
      ...(record?.error ? { error: record.error } : {}),
      ...(panelStyle !== undefined ? { panelStyle } : {}),
      reviews: record?.reviews,
      triangles: record?.triangles,
      report: r && {
        time: r.time,
        steps: r.steps,
        toolCalls: r.toolCalls,
        tokens: r.tokens,
        cost: r.cost,
      },
      human: h,
      panelScore: p,
    })),
    reviewers: verdicts.stats,
    panel: panel.stats,
    estimate: { fullTrials, fullRuns, builds: buildEstimate, reviews: reviewEstimate },
  });
  console.log(`Wrote ${path.join(out, "README.md")}.`);
}

/** Half-size, 128-colour copies keep the evaluation folder small; without ImageMagick, full size. */
function smallSheet(source: string, target: string, size = "768x512") {
  const result = spawnSync("magick", [source, "-resize", size, "-colors", "128", target]);
  if (result.status !== 0) fs.copyFileSync(source, target);
}

/** Billed (Claude, per token) and API-equivalent spend of the builds and reviewer runs. */
function spendSummary(
  runs: Array<{ report?: RunReport | undefined }>,
  results: ReviewResult[],
): string {
  const reports = runs.flatMap((run) => (run.report ? [run.report] : []));
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const buildBilled = sum(reports.map((r) => r.cost.totalUsd));
  const buildApi = sum(reports.map((r) => r.cost.apiEquivalentUsd));
  const reviewBilled = sum(results.map((result) => result.billedUsd ?? 0));
  const reviewApi = sum(results.map((result) => result.apiUsd ?? 0));
  return table(
    ["", "Billed to the Anthropic key", "API-equivalent (including Codex at API prices)"],
    [
      ["Builds (with their Sol reviews)", usd(buildBilled), usd(buildApi)],
      ["Reviewer benchmark", usd(reviewBilled), usd(reviewApi)],
      ["Total", usd(buildBilled + reviewBilled), usd(buildApi + reviewApi)],
    ],
  );
}

function statRow(row: ReviewerStats) {
  return [
    label(row.reviewer),
    row.calls,
    row.errors,
    percent(row.readyRate),
    row.judged ? percent(row.agreement) : "pending",
    row.judged ? `${row.falsePasses} (${percent(row.falsePassRate)})` : "pending",
    row.judged ? `${row.falseFails} (${percent(row.falseFailRate)})` : "pending",
    percent(row.repeatConsistency),
    ...(settings.twins ? [percent(row.geometryConsistency)] : []),
    ...(settings.style ? [row.openedPerCall?.toFixed(1) ?? "–"] : []),
    row.medianMs ? `${(row.medianMs / 1000).toFixed(1)} s` : "–",
    usd(row.billedUsd),
    usd(row.apiUsd),
  ];
}

function totals(
  builds: ReturnType<typeof estimateRuns>,
  reviews: Array<{
    usd: { low: number; high: number } | null;
    minutes: { low: number; high: number } | null;
    model: string;
  }>,
  plan: (model: string) => boolean,
) {
  type Range = { low: number; high: number };
  const sum = (rows: Array<Range | null>): Range =>
    rows.reduce<Range>(
      (total, row) => ({ low: total.low + (row?.low ?? 0), high: total.high + (row?.high ?? 0) }),
      { low: 0, high: 0 },
    );
  const billedBuilds = sum(builds.filter((row) => !plan(row.model)).map((row) => row.usd));
  const billedReviews = sum(reviews.filter((row) => !plan(row.model)).map((row) => row.usd));
  const allBuilds = sum(builds.map((row) => row.usd));
  const allReviews = sum(reviews.map((row) => row.usd));
  const buildMinutes = sum(builds.map((row) => row.minutes));
  const reviewMinutes = reviews.flatMap((row) => (row.minutes ? [row.minutes] : []));
  const fmt = (value: { low: number; high: number }) => `${usd(value.low)}–${usd(value.high)}`;
  return [
    `**Totals.** Billed to the Anthropic key: builds ${fmt(billedBuilds)}, reviews ${fmt(billedReviews)}. At API prices including Codex: builds ${fmt(allBuilds)}, reviews ${fmt(allReviews)}.`,
    `Builds run one at a time (one Blender, one app): ${Math.round(buildMinutes.low / 60)}–${Math.round(buildMinutes.high / 60)} hours. Reviewers run side by side, so reviewing takes as long as the slowest: about ${reviewMinutes.length ? Math.round(Math.max(...reviewMinutes.map((row) => row.high))) : "–"} minutes.`,
  ].join(" ");
}

/**
 * Suggested setups from the data: the best-rated builder and the most accurate
 * reviewer (fewest false passes on ties), and budget picks within reach of them
 * for less. Not enough data gives no suggestion rather than a guess.
 */
function recommend(
  builders: Array<{
    builder: string;
    score?: number | undefined;
    ship?: number | undefined;
    api?: number | undefined;
    runs: number;
  }>,
  reviewers: ReviewerStats[],
  rated: boolean,
  fullTrials: number,
) {
  const scored = builders.filter((row) => row.score !== undefined);
  if (!rated || scored.length < 3 || scored.some((row) => row.runs < 2) || reviewers.length < 3)
    return `Not enough data for presets: this needs human ratings of at least three builders with two or more trials each (the full matrix uses ${fullTrials}), and three or more reviewers. Pilot numbers only validate the pipeline and the estimate.`;
  const best = scored[0]!;
  const budget = scored
    .filter((row) => row.score! >= best.score! - 0.5 && row.api !== undefined)
    .sort((a, b) => a.api! - b.api!)[0]!;
  const accurate = [...reviewers]
    .filter((row) => row.agreement !== null)
    .sort((a, b) => b.agreement! - a.agreement! || a.falsePasses - b.falsePasses);
  const top = accurate[0]!;
  const cheap = accurate
    .filter((row) => row.agreement! >= top.agreement! - 0.1)
    .sort((a, b) => (a.apiUsd ?? 0) - (b.apiUsd ?? 0))[0]!;
  return table(
    ["Preset", "Builder", "Reviewer", "Why"],
    [
      [
        "Frontier",
        label(best.builder),
        label(top.reviewer),
        `best human score ${best.score!.toFixed(2)}; reviewer agreement ${percent(top.agreement)}, ${top.falsePasses} false passes`,
      ],
      [
        "Budget",
        label(budget.builder),
        label(cheap.reviewer),
        `within 0.5 of the best score for ${usd(budget.api)} a run; reviewer within 10 points of the best agreement for the least`,
      ],
    ],
  );
}

switch (command) {
  case "build":
    await build();
    break;
  case "board":
    if (values.serve) serveBoard(Number(rest[0] ?? 8765));
    else board();
    break;
  case "cases":
    await writeCases();
    break;
  case "import":
    await importRatings(rest);
    break;
  case "report":
    report();
    break;
  default:
    console.error(
      "Usage: benchmark build | board | cases [--twins] | import <ratings.json>... | report --out <folder>",
    );
    process.exitCode = 2;
}
