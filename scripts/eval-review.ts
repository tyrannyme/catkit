/**
 * Runs CatKit's independent reviewer on saved cases, without Blender or the
 * modeling agent:
 *   pnpm eval:review [case ...] [--runs N]
 *     [--reviewer <model[:effort]>]... [--cases <folder>] [--panel] [--json <file>]
 *     [--concurrency N] [--call-minutes 3]
 * Each folder in evals/review (or --cases) holds case.json, the renders the
 * reviewer would see and any references. --reviewer picks the judge, GPT-6.1
 * Sol at high by default; several run side by side, each with up to N calls in
 * flight (--concurrency, at most 4 for Claude), retrying rate limits; a Codex
 * usage limit stops the Codex reviewers. Several reviewers or runs print each one's agreement with
 * the expected verdicts, false passes and fails, consistency, time and cost.
 * --panel asks each reviewer for a 1–5 score and a ship call instead of a
 * verdict, to compare with human scores. --json saves every answer and the
 * statistics. To add a case from a human correction, render a saved GLB into
 * a new folder, then write its case.json:
 *   pnpm eval:review --render <model.glb> <case folder>
 * Codex judges use the login in ~/.codex, Claude and OpenCode Go the keys in
 * CatKit's providers.json; rendering needs a Blender on CATKIT_BLENDER_PORT.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { judgeReview, readyReviewer, type ReviewInput } from "../agent/lib/ready-review.ts";
import { packIndex, reviewerTools, styleContext } from "../agent/lib/review-tools.ts";
import { getPack, readModelBytes } from "../src/main/store.ts";
import { renderBlenderPreview } from "../agent/lib/blender-preview.ts";
import { defaultReviewer, roleLabel, type RoleChoice } from "../src/shared/agent-setup.ts";
import { apiCostUsd, stepCostUsd } from "../src/shared/model-pricing.ts";
import { conductorProvider } from "../src/shared/models.ts";
import {
  parseRole,
  percent,
  reviewerStats,
  roleSpec,
  scoreRubric,
  styleRubric,
  table,
  usageLimitPattern,
  usd,
  type CaseTruth,
  type ReviewResult,
  type Verdict,
} from "./benchmark-lib.ts";

export type ReviewCase = Omit<ReviewInput, "renders" | "references"> & {
  renders: string[];
  references: Array<Omit<ReviewInput["references"][number], "image"> & { file: string }>;
  /**
   * Each defect pattern must match at least one reported defect. Without it, as for
   * benchmark results not yet rated, answers are recorded but not checked.
   */
  expect?: { verdict: Verdict; defects?: string[] };
  source: string;
  /** Cases with the same key show the same geometry, such as colourways of one model. */
  geometry?: string;
  /** A human rating the case came from: its 1–5 score and notes. */
  human?: { score: number | null; notes: string[]; style?: number | null };
  /**
   * A pack in this checkout's data holding the candidate (modelId) beside its
   * style models. The reviewer gets its index and view_model / view_reference,
   * served from the pack's review-render cache.
   */
  pack?: { packId: string; modelId: string };
  /** The candidate staged beside the style models, for the panel's style fit. */
  stage?: string;
};

/** A case as eval:review runs it. */
export type LoadedCase = {
  input: ReviewInput;
  expect: ReviewCase["expect"];
  truth: Omit<CaseTruth, "case">;
  pack?: ReviewCase["pack"];
  /** Base64 PNG of the staged render. */
  stage?: string;
};

const root = fileURLToPath(new URL("..", import.meta.url));
const casesDir = path.join(root, "evals", "review");
process.env.CATKIT_APP_ROOT ??= root;
process.env.CODEX_HOME ??= path.join(os.homedir(), ".codex");
// Claude and OpenCode Go keys are read from providers.json beside the pack data.
process.env.CATKIT_DATA_DIR ??= path.join(
  process.env.CATKIT_USER_DATA ?? path.join(root, ".catkit-data"),
  "packs-data",
);

export function loadReviewCase(directory: string): LoadedCase {
  const {
    renders,
    references,
    expect,
    source: _source,
    geometry,
    human,
    pack,
    stage,
    ...rest
  } = JSON.parse(fs.readFileSync(path.join(directory, "case.json"), "utf8")) as ReviewCase;
  const image = (file: string) => {
    const bytes = fs.readFileSync(path.join(directory, file)).toString("base64");
    return file.endsWith(".png") ? bytes : `data:image/jpeg;base64,${bytes}`;
  };
  return {
    input: {
      ...rest,
      renders: renders.map(image),
      references: references.map(({ file, ...reference }) => ({
        ...reference,
        image: image(file),
      })),
    },
    expect,
    truth: {
      ...(expect ? { verdict: expect.verdict } : {}),
      ...(geometry ? { geometry } : {}),
      ...(human ? { score: human.score } : {}),
      ...(human?.style !== undefined ? { style: human.style } : {}),
    },
    ...(pack ? { pack } : {}),
    ...(stage ? { stage: image(stage) } : {}),
  };
}

export function checkVerdict(
  result: { verdict: string; defects: string[] },
  expect: NonNullable<ReviewCase["expect"]>,
): string[] {
  const failures = result.verdict === expect.verdict ? [] : [`verdict ${result.verdict}`];
  for (const pattern of expect.defects ?? [])
    if (!result.defects.some((defect) => new RegExp(pattern, "i").test(defect)))
      failures.push(`no defect matches /${pattern}/i`);
  return failures;
}

const panelSystem = `You rate finished game assets for a curated asset pack. You see the asset's brief, a review sheet of the exported model (perspective, front, side, back and low three-quarter views) and the reference it should match. Score it on this scale:
${scoreRubric.join("\n")}
"ship" is whether you would put it in the pack as it is. Judge only what the images show against the brief and reference.

Reply with JSON only: {"score":1-5,"ship":true|false,"reason":"one sentence"}`;

const stylePanelSystem = `You rate finished game assets for a curated asset pack whose style is set by existing models. You see the asset's brief and the pack style, a review sheet of the exported model (perspective, front, side, back and low three-quarter views), and the model staged beside the pack's style models at their own scale. Score its quality on this scale:
${scoreRubric.join("\n")}
Score separately how well it fits the style models' set:
${styleRubric.join("\n")}
"ship" is whether you would put it in the pack as it is. Judge only what the images show.

Reply with JSON only: {"score":1-5,"style":1-5,"ship":true|false,"reason":"one sentence"}`;

/**
 * An LLM panel score of one asset, on the human board's scale; with a staged
 * render, also its style fit.
 */
export async function judgePanel(
  input: ReviewInput,
  reviewer: RoleChoice,
  stage?: string,
  abortSignal?: AbortSignal,
) {
  const references = input.references
    .map((reference, index) => `Image ${index + (stage ? 3 : 2)}: reference "${reference.name}".`)
    .join("\n");
  const started = performance.now();
  const reply = await readyReviewer.judge(
    {
      system: stage ? stylePanelSystem : panelSystem,
      prompt: `Brief for "${input.name}":\n${input.brief}${stage ? `\n\nPack style:\n${input.styleNotes}` : ""}\n\nImage 1: review sheet of the exported model.${stage ? "\nImage 2: the model, first on the left, beside the pack's style models at their own scale." : ""}\n${references}`,
      images: [
        input.renders[0]!,
        ...(stage ? [stage] : []),
        ...input.references.map((reference) => reference.image),
      ],
      reviewer,
    },
    abortSignal,
  );
  const judgeMs = Math.round(performance.now() - started);
  const { text, usage } = typeof reply === "string" ? { text: reply, usage: undefined } : reply;
  const answered = { ...(usage ? { usage } : {}), judgeMs };
  try {
    const parsed = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
      score?: unknown;
      style?: unknown;
      ship?: unknown;
      reason?: unknown;
    };
    const score = Number(parsed.score);
    if (!Number.isInteger(score) || score < 1 || score > 5) throw new Error("no score");
    const style = Number(parsed.style);
    if (stage && (!Number.isInteger(style) || style < 1 || style > 5)) throw new Error("no style");
    return {
      score,
      ...(stage ? { style } : {}),
      ship: parsed.ship === true,
      reason: typeof parsed.reason === "string" ? parsed.reason : "",
      ...answered,
    };
  } catch {
    throw Object.assign(new Error(`The panel did not reply with a score: ${text.slice(0, 200)}`), {
      answered,
    });
  }
}

/** Renders what the reviewer sees and starts a case.json to complete by hand. */
async function render(glb: string, directory: string) {
  fs.mkdirSync(directory, { recursive: true });
  const model = fs.readFileSync(glb);
  const sheets = [];
  for (const view of ["review", "contacts"] as const) {
    const result = await renderBlenderPreview({
      model,
      userPrompt: `Render ${path.basename(glb)} for a reviewer regression case`,
      view,
    });
    fs.writeFileSync(
      path.join(directory, `${view}.png`),
      Buffer.from(result.previewBase64, "base64"),
    );
    sheets.push(result);
  }
  const [review, contacts] = sheets;
  const draft = path.join(
    directory,
    fs.existsSync(path.join(directory, "case.json")) ? "rendered.json" : "case.json",
  );
  fs.writeFileSync(
    draft,
    `${JSON.stringify(
      {
        mode: "ready",
        name: path.basename(glb, ".glb"),
        brief: "",
        styleNotes: "",
        measurements: {
          triangles: review!.report.triangles,
          materials: review!.report.materials.length,
          size: review!.report.bounds.size.map((value) => Number(value.toFixed(3))),
        },
        renders: ["review.png", "contacts.png"],
        contacts: contacts!.contactLayout?.panels.map(({ kind, parts }) => ({ kind, parts })) ?? [],
        references: [],
        expect: { verdict: "revise", defects: [] },
        source: "",
      },
      null,
      2,
    )}\n`,
  );
  console.log(`Wrote the renders and ${path.basename(draft)} to ${directory}.`);
}

type Options = {
  names: string[];
  dir: string;
  runs: number;
  reviewers: RoleChoice[];
  panel: boolean;
  json?: string | undefined;
  /** Calls in flight per reviewer; Claude reviewers take at most claudeConcurrency. */
  concurrency: number;
  /** A call still running after this long is abandoned and counted as an error. */
  callMinutes: number;
};

/**
 * A case's review pack as the app's reviewer sees it: the pack index, the style
 * models measured beside the candidate and tools to open other models and
 * references. Views come only from the review-render cache the benchmark filled,
 * so reviewing never needs Blender.
 */
function reviewPack({ packId, modelId }: NonNullable<ReviewCase["pack"]>) {
  const pack = getPack(packId);
  const candidate = pack.models.find((model) => model.id === modelId);
  if (!candidate) throw new Error(`Review pack ${packId} has no model ${modelId}.`);
  const tools = reviewerTools({
    packId,
    candidates: [candidate],
    shown: new Map([
      [`${modelId}/sheet`, 1],
      [`${modelId}/contacts`, 2],
    ]),
    render: async () => {
      throw new Error("That view was not rendered for this case; use the sheet or another view.");
    },
  });
  const style = styleContext(pack, candidate, readModelBytes(packId, modelId));
  return { index: packIndex(pack, [modelId]), tools, ...(style ? { style } : {}) };
}

/** Claude's per-key rate limits are tighter than the Codex plan's. */
const claudeConcurrency = 4;
const rateLimited = /\b429\b|\b529\b|rate[ _-]?limit|too many requests|overloaded/i;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Every reviewer at once, each with up to `concurrency` calls in flight. A rate
 * limit backs off and retries without counting as an answer; a Codex usage limit
 * stops the Codex reviewers. Answers are saved sorted, after every one.
 */
async function run({
  names,
  dir,
  runs,
  reviewers,
  panel,
  json,
  concurrency,
  callMinutes,
}: Options) {
  const callMs = callMinutes * 60_000;
  const cases = (
    names.length
      ? names
      : fs.readdirSync(dir).filter((name) => fs.existsSync(path.join(dir, name, "case.json")))
  ).sort();
  const loaded = cases.map((name) => ({ name, ...loadReviewCase(path.join(dir, name)) }));
  const truths = loaded.map(({ name, truth }) => ({ case: name, ...truth }));
  const labelled = reviewers.length > 1;
  let failed = 0;
  let codexStopped = false;
  const results: ReviewResult[] = [];
  const save = () => {
    if (!json) return;
    results.sort(
      (a, b) =>
        a.case.localeCompare(b.case) || a.reviewer.localeCompare(b.reviewer) || a.run - b.run,
    );
    fs.mkdirSync(path.dirname(json), { recursive: true });
    fs.writeFileSync(
      json,
      `${JSON.stringify(
        {
          at: new Date().toISOString(),
          mode: panel ? "panel" : "verdict",
          dir,
          runs,
          reviewers: reviewers.map(roleSpec),
          cases: truths,
          stats: reviewerStats(results, truths),
          results,
        },
        null,
        2,
      )}\n`,
    );
  };
  const priced = (usage?: Parameters<typeof apiCostUsd>[1] & { modelId: string }) =>
    usage
      ? {
          usage: {
            inputTokens: usage.inputTokens ?? 0,
            outputTokens: usage.outputTokens ?? 0,
            cacheReadTokens: usage.cacheReadTokens ?? 0,
            cacheWriteTokens: usage.cacheWriteTokens ?? 0,
          },
          billedUsd: stepCostUsd(usage.modelId, usage) ?? 0,
          ...(apiCostUsd(usage.modelId, usage) !== undefined
            ? { apiUsd: apiCostUsd(usage.modelId, usage)! }
            : {}),
        }
      : {};

  /** One answer, retrying rate limits; false when a usage limit stopped the reviewer. */
  async function judgeOne(
    reviewer: RoleChoice,
    { name, input, expect, pack: casePack, stage }: (typeof loaded)[number],
    attempt: number,
  ): Promise<boolean> {
    const codex = conductorProvider(reviewer.model) === "codex";
    const prefix = `${labelled ? `[${roleLabel(reviewer)}] ` : ""}${name}${runs > 1 ? ` #${attempt}` : ""}`;
    const base = { case: name, reviewer: roleSpec(reviewer), run: attempt };
    for (let retry = 0; ; retry++) {
      if (codex && codexStopped) return false;
      try {
        if (panel) {
          const result = await judgePanel(input, reviewer, stage, AbortSignal.timeout(callMs));
          results.push({
            ...base,
            score: result.score,
            ...(result.style !== undefined ? { style: result.style } : {}),
            ship: result.ship,
            judgeMs: result.judgeMs,
            ...priced(result.usage),
          });
          console.log(
            `${prefix}: ${result.score}/5${result.style !== undefined ? `, style ${result.style}/5` : ""}, ${result.ship ? "ship" : "no ship"} (human ${expect?.verdict ?? "unrated"}) in ${Math.round(result.judgeMs / 1000)} s — ${result.reason}`,
          );
        } else {
          const opened = casePack && reviewPack(casePack);
          const result = await judgeReview(
            opened
              ? {
                  ...input,
                  packIndex: opened.index,
                  ...(opened.style ? { style: opened.style } : {}),
                }
              : input,
            AbortSignal.timeout(callMs),
            reviewer,
            opened?.tools,
          );
          const failures = expect ? checkVerdict(result, expect) : [];
          failed += failures.length ? 1 : 0;
          results.push({
            ...base,
            verdict: result.verdict,
            defects: result.defects,
            ...(opened
              ? {
                  opened: opened.tools.consulted.map((item) =>
                    item.kind === "model" ? `${item.name} (${item.view})` : item.name,
                  ),
                }
              : {}),
            judgeMs: result.judgeMs,
            ...priced(result.usage),
          });
          console.log(
            `${!expect ? "answer" : failures.length ? "FAIL" : "pass"} ${prefix}: ${result.verdict}${expect ? ` (expected ${expect.verdict})` : ""} in ${Math.round(result.judgeMs / 1000)} s${failures.length ? ` — ${failures.join("; ")}` : ""}`,
          );
          for (const defect of result.defects) console.log(`  - ${defect}`);
        }
        save();
        return true;
      } catch (cause) {
        // A call past the limit counts as an error, not a verdict, and is not retried.
        const error =
          cause instanceof Error && /TimeoutError|AbortError/.test(cause.name)
            ? `Timed out after ${callMinutes} min.`
            : cause instanceof Error
              ? cause.message
              : String(cause);
        if (codex && usageLimitPattern.test(error)) {
          if (!codexStopped)
            console.error(
              `\nCodex reported a usage limit (${error.slice(0, 200)}). Stopping the Codex reviewers; the others continue.`,
            );
          codexStopped = true;
          process.exitCode = 3;
          return false;
        }
        // An empty reply is a dropped stream, not a judgement; a malformed one still counts.
        if (/did not reply with (?:JSON|a score): $/.test(error) && retry < 2) {
          console.log(`${prefix}: empty reply, asking again`);
          continue;
        }
        if (rateLimited.test(error) && retry < 8) {
          const wait = Math.min(120_000, 5_000 * 2 ** retry);
          console.log(`${prefix}: rate limited, retrying in ${wait / 1000} s`);
          await pause(wait);
          continue;
        }
        failed += 1;
        const answered = (cause as { answered?: { usage?: never; judgeMs?: number } }).answered;
        results.push({
          ...base,
          error: error.slice(0, 300),
          ...(answered?.judgeMs ? { judgeMs: answered.judgeMs } : {}),
          ...priced(answered?.usage),
        });
        console.log(`ERROR ${prefix}: ${error.slice(0, 300)}`);
        save();
        return true;
      }
    }
  }

  await Promise.all(
    reviewers.map(async (reviewer) => {
      const jobs = loaded.flatMap((item) =>
        Array.from({ length: runs }, (_, index) => ({ item, attempt: index + 1 })),
      );
      const width =
        conductorProvider(reviewer.model) === "anthropic"
          ? Math.min(concurrency, claudeConcurrency)
          : concurrency;
      await Promise.all(
        Array.from({ length: Math.max(1, width) }, async () => {
          for (let job = jobs.shift(); job; job = jobs.shift())
            if (!(await judgeOne(reviewer, job.item, job.attempt))) return;
        }),
      );
    }),
  );
  save();
  const stats = reviewerStats(results, truths);
  if (reviewers.length > 1 || runs > 1 || loaded.length > 1) {
    const ms = (value: number | null) => (value === null ? "–" : `${(value / 1000).toFixed(1)} s`);
    console.log(
      `\n${table(
        panel
          ? [
              "Reviewer",
              "Calls",
              "Errors",
              "Mean score",
              "MAE vs human",
              "Spearman",
              "Ship agreement",
              "Median time",
              "Billed",
              "API-equivalent",
            ]
          : [
              "Reviewer",
              "Calls",
              "Errors",
              "Agreement",
              "False passes",
              "False fails",
              "Repeat consistency",
              "Same-geometry consistency",
              "Median time",
              "Billed",
              "API-equivalent",
            ],
        stats.map((row) =>
          panel
            ? [
                row.reviewer,
                row.calls,
                row.errors,
                row.panel ? row.panel.meanScore.toFixed(2) : "–",
                row.panel?.mae?.toFixed(2) ?? "–",
                row.panel?.spearman?.toFixed(2) ?? "–",
                percent(row.panel?.shipAgreement),
                ms(row.medianMs),
                usd(row.billedUsd),
                usd(row.apiUsd),
              ]
            : [
                row.reviewer,
                row.calls,
                row.errors,
                percent(row.agreement),
                `${row.falsePasses} (${percent(row.falsePassRate)})`,
                `${row.falseFails} (${percent(row.falseFailRate)})`,
                percent(row.repeatConsistency),
                percent(row.geometryConsistency),
                ms(row.medianMs),
                usd(row.billedUsd),
                usd(row.apiUsd),
              ],
        ),
      )}`,
    );
  }
  if (json) console.log(`Saved ${results.length} answers to ${json}.`);
  process.exitCode ||= failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const base = process.env.INIT_CWD ?? process.cwd();
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      render: { type: "boolean" },
      runs: { type: "string" },
      reviewer: { type: "string", multiple: true },
      cases: { type: "string" },
      panel: { type: "boolean" },
      json: { type: "string" },
      concurrency: { type: "string" },
      "call-minutes": { type: "string", default: "3" },
    },
  });
  if (values.render) {
    if (!positionals[0] || !positionals[1]) {
      console.error("Usage: eval:review --render <model.glb> <case folder>");
      process.exit(2);
    }
    await render(path.resolve(base, positionals[0]), path.resolve(base, positionals[1]));
  } else {
    const reviewers = (values.reviewer ?? [])
      .flatMap((spec) => spec.split(","))
      .filter(Boolean)
      .map(parseRole);
    // The Codex provider's pending request does not keep Node's event loop alive.
    const keepAlive = setInterval(() => {}, 1000);
    await run({
      names: positionals,
      dir: values.cases ? path.resolve(base, values.cases) : casesDir,
      runs: Math.max(1, Number(values.runs) || 1),
      reviewers: reviewers.length ? reviewers : [defaultReviewer],
      panel: values.panel ?? false,
      json: values.json && path.resolve(base, values.json),
      concurrency: Math.max(1, Number(values.concurrency) || 1),
      callMinutes: Math.max(0.1, Number(values["call-minutes"]) || 3),
    }).finally(() => clearInterval(keepAlive));
  }
}
