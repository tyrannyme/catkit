/**
 * Scores CatKit's renderers against a converged path-traced reference, and measures how
 * fast the path tracer gathers samples, on a running CatKit over the DevTools protocol.
 * Run it on the real GPU, in a normal window, with a development build (or
 * `localStorage["catkit:render-bench"] = "on"` and a reload):
 *
 *   pnpm render-bench --cases-file <cases.json> [--out <folder>] [--cases a,b]
 *     [--modes capture,raster] [--size 1280x720] [--ref-samples 2048]
 *     [--clamped] [--no-reference] [--references <folder>] [--options '{"scale":0.5}']
 *     [--no-quality] [--no-throughput]
 *
 * The cases are scenes and models in your own packs, listed in a JSON file: an array of
 * `BenchCase` (below), each naming a pack, a scene or model, and a camera. By default it is
 * .catkit-data/render-bench/cases.json. Useful ones cover a large sunlit scene, an interior
 * lit by lamps, an HDRI-lit exterior, transmissive glass and a single emissive model.
 * --analytic needs no file.
 *
 * For each case it shows the scene or model in the studio's viewport (never saving
 * anything to the pack), sets the case's camera, and asks the renderer hook
 * (src/renderer/viewport-render-bench.ts) for each mode's image: a reference, a second
 * reference at a quarter of its samples with different samples (the reference's own noise
 * floor), then every other mode, each scored against the reference by mean ΔE76, SSIM and
 * mean luminance ratio (scripts/render-bench-lib.ts). Images, a montage per case with ΔE
 * heat maps, and results.json go to the output folder, by default
 * .catkit-data/render-bench/<time>/. A new renderer is one more entry in `renderModes` in
 * the hook; pass its name in --modes. --options are mode settings as JSON, passed to every
 * mode but the references (the live modes take `scale`, `frames`, `bounces`, `clamp`,
 * `steps`, `arc`, `profileRuns`, `keep`, `hold`). --clamped also renders `reference-clamped` (today's indirect clamp, no
 * denoiser) and its own quarter, and scores every mode against it as well: on scenes with
 * local lights the unclamped reference keeps fireflies at any count. --no-reference skips
 * the references and scores, for timing runs. --references <folder> takes each reference
 * from an earlier run's <folder>/<case>/<name>.png where there is one, instead of rendering
 * it again: references must come from the progressive tracer, so a run with the live trace
 * on (which refuses to render them) reads them from a run with it off.
 *
 * --analytic a,b (or "all") renders scenes with known answers instead
 * (src/renderer/viewport-render-bench-analytic.ts): each renderer in --modes, from
 * "wavefront", "megakernel" and "raster" with the live trace off, or "live" with it on,
 * measured against the value physics gives (--options '{"samples":256}' changes the
 * samples). The HDRI case needs a pack holding Poly Haven's Kloofendal 43d Clear (Pure Sky).
 * A row fails when it is off by more than its tolerance plus three standard errors.
 *
 * The throughput part times the tracer gathering samples flat out, GPU-synced, at a few
 * sizes and bounce counts, with both of the library's backends, and times rebuilding the
 * traced scene. The pack data comes from .catkit-data (CATKIT_USER_DATA to change).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  decodePng,
  deltaE76Map,
  encodePng,
  heatMap,
  meanDeltaE76,
  montage,
  score,
  type Image,
  type Score,
} from "./render-bench-lib.ts";

type Pose = {
  position: [number, number, number];
  target: [number, number, number];
  projection: "perspective" | "orthographic";
  fov: number;
  viewHeight?: number;
};

/** One entry of the cases file. */
type BenchCase = {
  id: string;
  /** What the case covers. */
  why: string;
  packId: string;
  sceneId?: string;
  /** Shows this model in the Model view instead of a scene. */
  modelId?: string;
  pose: Pose;
  /** Also run the full throughput matrix on it. */
  throughput?: boolean;
};

const { values: args } = parseArgs({
  options: {
    out: { type: "string" },
    cases: { type: "string" },
    "cases-file": { type: "string" },
    modes: { type: "string", default: "capture,traced-12s,raster" },
    size: { type: "string", default: "1280x720" },
    "ref-samples": { type: "string", default: "2048" },
    "no-quality": { type: "boolean", default: false },
    "no-throughput": { type: "boolean", default: false },
    clamped: { type: "boolean", default: false },
    "no-reference": { type: "boolean", default: false },
    references: { type: "string" },
    options: { type: "string", default: "{}" },
    analytic: { type: "string" },
  },
});
const [width, height] = args.size.split("x").map(Number) as [number, number];
const refSamples = Number(args["ref-samples"]);
const app = path.join(import.meta.dirname, "..");
const data = process.env.CATKIT_USER_DATA ?? path.join(app, ".catkit-data");
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = path.resolve(args.out ?? path.join(data, "render-bench", stamp));
const casesFile = path.resolve(args["cases-file"] ?? path.join(data, "render-bench", "cases.json"));
if (!args.analytic && !fs.existsSync(casesFile))
  throw new Error(`No cases at ${casesFile}. Describe them there or pass --cases-file.`);
const cases = args.analytic ? [] : (JSON.parse(fs.readFileSync(casesFile, "utf8")) as BenchCase[]);
const chosen = args.cases
  ? cases.filter((item) => args.cases!.split(",").includes(item.id))
  : cases;
const modes = args.modes.split(",").filter(Boolean);
const modeOptions = JSON.parse(args.options) as Record<string, number>;

// The DevTools protocol, as ui-bench.mjs drives it.
const port = fs.readFileSync(path.join(data, "DevToolsActivePort"), "utf8").split("\n")[0];
const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}>;
const page = targets.find((item) => item.type === "page" && !item.url.startsWith("devtools"));
if (!page) throw new Error("CatKit has no window open.");
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => (socket.onopen = resolve));
let lastId = 0;
const replies = new Map<number, { resolve(value: unknown): void; reject(cause: Error): void }>();
socket.onmessage = ({ data: text }) => {
  const message = JSON.parse(String(text));
  if (!message.id) return;
  const reply = replies.get(message.id)!;
  replies.delete(message.id);
  if (message.error) reply.reject(new Error(JSON.stringify(message.error)));
  else reply.resolve(message.result);
};
const send = (method: string, params = {}) =>
  new Promise<any>((resolve, reject) => {
    const id = ++lastId;
    replies.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
/** Calls `window.__catkitRenderBench[method](...args)` in the page. */
async function bench<T>(method: string, ...params: unknown[]): Promise<T> {
  const reply = await send("Runtime.evaluate", {
    expression: `window.__catkitRenderBench.${method}(...${JSON.stringify(params)})`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (reply.exceptionDetails)
    throw new Error(reply.exceptionDetails.exception?.description ?? "Evaluation failed.");
  return reply.result.value as T;
}

function gpuState() {
  try {
    return execFileSync(
      "nvidia-smi",
      [
        "--query-gpu=name,utilization.gpu,memory.used,clocks.sm,power.draw,temperature.gpu",
        "--format=csv,noheader",
      ],
      { encoding: "utf8" },
    ).trim();
  } catch {
    return "nvidia-smi unavailable";
  }
}

type TraceStats = {
  width: number;
  height: number;
  samples: number;
  meanSamples: number;
  buildMs: number;
  setSceneMs: number;
  updateTransformsMs: number;
  firstRoundMs: number;
  gatherMs: number;
  gatherSamples: number;
  rounds: number;
  traceMs: number;
  denoiseMs: number;
  denoised: boolean;
};
type Rendered = {
  width: number;
  height: number;
  pixels: string;
  wallMs: number;
  trace?: TraceStats;
  frameMs?: number;
  timings?: Record<string, number>;
  images?: Record<string, string>;
};

const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

await send("Page.bringToFront");
if (
  !(
    await send("Runtime.evaluate", {
      expression: "!!window.__catkitRenderBench",
      returnByValue: true,
    })
  ).result.value
)
  throw new Error(
    'CatKit has no render bench hook: run a development build, or set localStorage["catkit:render-bench"] = "on" and reload.',
  );
fs.mkdirSync(out, { recursive: true });
const results: Record<string, unknown> = {
  date: new Date().toISOString(),
  commit: (() => {
    try {
      return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
        cwd: app,
        encoding: "utf8",
      }).trim();
    } catch {
      return null;
    }
  })(),
  size: [width, height],
  referenceSamples: refSamples,
  modeOptions,
  gpuBefore: gpuState(),
  cases: {},
  throughput: [],
};
const save = () =>
  fs.writeFileSync(path.join(out, "results.json"), JSON.stringify(results, null, 2));
console.log(`render bench → ${out}`);
console.log(`GPU: ${results.gpuBefore}`);

/** Pixels of a mode's image, saved as a PNG. */
function image(caseDir: string, name: string, rendered: Rendered): Image {
  const pixels: Image = {
    width: rendered.width,
    height: rendered.height,
    data: new Uint8Array(Buffer.from(rendered.pixels, "base64")),
  };
  fs.writeFileSync(path.join(caseDir, `${name}.png`), encodePng(pixels));
  return pixels;
}

/**
 * A mode's further images (as live-moving's `keep` and `hold` return them), saved as
 * <mode>-<name>.png, and what they measure: flicker, the mean ΔE76 between consecutive
 * frames over the last moving frames (`flickerMoving`, which includes the motion itself)
 * and the first held ones (`flickerHeld`); `stopJump`, from the last moving frame to the
 * first held one; and the last held frame's ΔE76, SSIM and luminance ratio.
 */
function moreImages(
  caseDir: string,
  mode: string,
  rendered: Rendered,
  last: Image,
  reference: Image | null,
): Record<string, number> {
  const images = new Map<string, Image>();
  for (const [name, pixels] of Object.entries(rendered.images ?? {}))
    images.set(name, image(caseDir, `${mode}-${name}`, { ...rendered, pixels }));
  const numbered = (prefix: string) =>
    [...images.keys()]
      .filter((name) => name.startsWith(prefix))
      .map((name) => Number(name.slice(prefix.length)))
      .sort((a, b) => a - b);
  const meanStep = (sequence: Image[]) => {
    if (sequence.length < 2) return NaN;
    let sum = 0;
    for (let index = 1; index < sequence.length; index++)
      sum += meanDeltaE76(sequence[index]!, sequence[index - 1]!);
    return sum / (sequence.length - 1);
  };
  const result: Record<string, number> = {};
  // moving-k is k frames before the last.
  const moving = numbered("moving-")
    .reverse()
    .map((k) => images.get(`moving-${k}`)!);
  if (moving.length) result.flickerMoving = meanStep([...moving, last]);
  const heldFrames = numbered("held-");
  if (heldFrames.length) {
    const first = images.get(`held-${heldFrames[0]}`)!;
    result.stopJump = meanDeltaE76(first, last);
    const consecutive = heldFrames.filter((frame, index) => frame === index + 1);
    if (consecutive.length > 1)
      result.flickerHeld = meanStep(consecutive.map((frame) => images.get(`held-${frame}`)!));
    const final = heldFrames.at(-1)!;
    result.heldFrames = final;
    if (reference) {
      const scored = score(images.get(`held-${final}`)!, reference);
      result.heldDeltaE = scored.deltaE;
      result.heldSsim = scored.ssim;
      result.heldLuminance = scored.luminanceRatio;
    }
  }
  return result;
}

if (args.analytic) {
  type Row = {
    quantity: string;
    expected: number;
    measured: number;
    error: number;
    tolerance: number;
    note?: string;
  };
  const names = ["analytic-sphere-0.5", "analytic-sphere-0.8", "analytic-sphere-0.5-back"]
    .concat(["analytic-sphere-occluded"])
    .concat(["analytic-furnace-0.5"])
    .concat(["analytic-furnace-1", "analytic-sun-sky", "analytic-sun-hdri"])
    .concat(["analytic-sun-glass"])
    .filter((name) => args.analytic === "all" || args.analytic!.split(",").includes(name));
  const renderers =
    args.modes === "capture,traced-12s,raster" ? ["wavefront", "megakernel", "raster"] : modes;
  const analytic: Record<string, unknown> = {};
  results.analytic = analytic;
  let failed = 0;
  for (const name of names)
    for (const renderer of renderers) {
      const started = performance.now();
      const result = await bench<{
        why: string;
        rows: Row[];
        images: Record<string, string>;
        size: [number, number];
      }>("analytic", name, renderer, modeOptions);
      const caseDir = path.join(out, name);
      fs.mkdirSync(caseDir, { recursive: true });
      for (const [image, pixels] of Object.entries(result.images))
        fs.writeFileSync(
          path.join(caseDir, `${renderer}-${image}.png`),
          encodePng({
            width: result.size[0],
            height: result.size[1],
            data: new Uint8Array(Buffer.from(pixels, "base64")),
          }),
        );
      analytic[`${name}/${renderer}`] = { why: result.why, rows: result.rows };
      save();
      console.log(
        `\n${name} — ${renderer} (${result.why}), ${round((performance.now() - started) / 1000, 1)} s`,
      );
      for (const row of result.rows) {
        const off = row.measured - row.expected;
        // JSON carries NaN as null.
        row.expected ??= NaN;
        const verdict = Number.isNaN(row.expected)
          ? ""
          : Math.abs(off) <= row.tolerance + 3 * row.error
            ? "ok"
            : "FAIL";
        if (verdict === "FAIL") failed++;
        const sigma = row.error > 0 ? ` (${round(off / row.error, 1)}σ)` : "";
        console.log(
          `  ${row.quantity.padEnd(42)} expected ${Number.isNaN(row.expected) ? "-" : row.expected.toPrecision(5)}  measured ${row.measured.toPrecision(5)} ± ${row.error.toPrecision(2)}${sigma}  ${verdict}${row.note ? `  ${row.note}` : ""}`,
        );
      }
    }
  await bench("close");
  save();
  console.log(`\n${failed} rows failed. ${path.join(out, "results.json")}`);
  socket.close();
  process.exit(0);
}

const table: string[] = [];
const row = (...cells: Array<string | number>) =>
  cells
    .map((cell, index) => String(cell).padEnd(index === 0 ? 18 : index === 1 ? 14 : 9))
    .join(" ");

if (!args["no-quality"]) {
  table.push(
    row(
      "case",
      "mode",
      "ΔE76",
      "SSIM",
      "lum",
      ...(args.clamped ? ["ΔE clamp", "SSIM clamp"] : []),
      "wall s",
      "spp",
      "notes",
    ),
  );
  for (const item of chosen) {
    const caseDir = path.join(out, item.id);
    fs.mkdirSync(caseDir, { recursive: true });
    const opened = await bench<{ loadMs: number; camera: Pose; canvas: [number, number] }>("open", {
      packId: item.packId,
      ...(item.sceneId ? { sceneId: item.sceneId } : {}),
      ...(item.modelId ? { modelId: item.modelId } : {}),
    });
    console.log(`${item.id}: loaded in ${opened.loadMs} ms`);
    const request = (options?: Record<string, number>) => ({
      pose: item.pose,
      width,
      height,
      ...(options ? { options } : {}),
    });
    const entry: Record<string, unknown> = { ...item, loadMs: opened.loadMs, modes: {} };
    (results.cases as Record<string, unknown>)[item.id] = entry;
    const record = (name: string, rendered: Rendered, scored?: Score, clamped?: Score) => {
      const { pixels: _pixels, ...rest } = rendered;
      (entry.modes as Record<string, unknown>)[name] = {
        ...rest,
        ...(scored ? { score: scored } : {}),
        ...(clamped ? { scoreClamped: clamped } : {}),
      };
      const trace = rendered.trace;
      const timings = rendered.timings
        ? ` (${Object.entries(rendered.timings)
            .map(([key, value]) => `${key} ${round(value, 2)}`)
            .join(", ")})`
        : "";
      table.push(
        row(
          item.id,
          name,
          scored ? round(scored.deltaE, 2) : "-",
          scored ? round(scored.ssim, 4) : "-",
          scored ? round(scored.luminanceRatio, 3) : "-",
          ...(args.clamped
            ? [clamped ? round(clamped.deltaE, 2) : "-", clamped ? round(clamped.ssim, 4) : "-"]
            : []),
          round(rendered.wallMs / 1000, 2),
          trace ? trace.samples : "-",
          rendered.frameMs !== undefined
            ? `frame ${round(rendered.frameMs, 2)} ms${timings}`
            : trace
              ? `${trace.denoised ? "denoised" : "raw"}, trace ${round(trace.traceMs / 1000, 2)} s${timings}`
              : timings,
        ),
      );
      save();
    };

    const tiles: Array<{ label: string; image: Image }> = [];
    const heat: Array<{ label: string; image: Image }> = [];
    const heatClamped: Array<{ label: string; image: Image }> = [];
    let reference: Image | null = null;
    let referenceClamped: Image | null = null;
    const compare = (name: string, rendered: Rendered, label: string) => {
      const test = image(caseDir, name, rendered);
      const scored = reference ? score(test, reference) : undefined;
      const clamped = referenceClamped ? score(test, referenceClamped) : undefined;
      if (rendered.images) {
        const extra = moreImages(caseDir, name, rendered, test, reference);
        const { images: _images, ...rest } = rendered;
        rendered = { ...rest, timings: { ...rendered.timings, ...extra } };
      }
      record(name, rendered, scored, clamped);
      tiles.push({ label, image: test });
      if (reference && scored)
        heat.push({
          label: `${name} de ${round(scored.deltaE, 2)}`,
          image: heatMap(deltaE76Map(test, reference), width, height),
        });
      if (referenceClamped && clamped)
        heatClamped.push({
          label: `${name} vs clamped de ${round(clamped.deltaE, 2)}`,
          image: heatMap(deltaE76Map(test, referenceClamped), width, height),
        });
    };
    /** A reference from --references if it has one, otherwise rendered now. */
    const renderReference = async (
      name: string,
      mode: string,
      options: Record<string, number>,
    ): Promise<Rendered> => {
      const cached = args.references && path.join(args.references, item.id, `${name}.png`);
      if (cached && fs.existsSync(cached)) {
        const loaded = decodePng(fs.readFileSync(cached));
        if (loaded.width !== width || loaded.height !== height)
          throw new Error(`${cached} is ${loaded.width}×${loaded.height}, not ${width}×${height}.`);
        console.log(`${item.id}: ${name} from ${cached}`);
        return {
          width,
          height,
          pixels: Buffer.from(loaded.data).toString("base64"),
          wallMs: 0,
        };
      }
      return bench<Rendered>("render", mode, request(options));
    };
    if (!args["no-reference"]) {
      const referenceRun = await renderReference("reference", "reference", {
        samples: refSamples,
      });
      reference = image(caseDir, "reference", referenceRun);
      record("reference", referenceRun);
      tiles.push({ label: `reference ${referenceRun.trace?.samples ?? ""} spp`, image: reference });
      if (args.clamped) {
        const clampedRun = await renderReference("reference-clamped", "reference-clamped", {
          samples: refSamples,
        });
        compare("reference-clamped", clampedRun, `clamped ${clampedRun.trace?.samples} spp`);
        referenceClamped = image(caseDir, "reference-clamped", clampedRun);
      }
      const quarter = await renderReference("reference-quarter", "reference", {
        samples: Math.round(refSamples / 4),
        seed: 1 << 16,
      });
      compare("reference-quarter", quarter, `reference ${quarter.trace?.samples} spp`);
      if (args.clamped) {
        const clampedQuarter = await renderReference(
          "reference-clamped-quarter",
          "reference-clamped",
          { samples: Math.round(refSamples / 4), seed: 1 << 16 },
        );
        compare(
          "reference-clamped-quarter",
          clampedQuarter,
          `clamped ${clampedQuarter.trace?.samples} spp`,
        );
      }
    }
    for (const mode of modes) {
      const rendered = await bench<Rendered>("render", mode, request(modeOptions));
      compare(mode, rendered, mode);
    }
    const legend = {
      label: "de 0 to 20",
      image: heatMap(new Float32Array(width * height), width, height),
    };
    fs.writeFileSync(
      path.join(caseDir, "montage.png"),
      encodePng(
        montage(
          [
            tiles,
            ...(heat.length ? [[legend, ...heat]] : []),
            ...(heatClamped.length ? [[legend, ...heatClamped]] : []),
          ],
          2,
        ),
      ),
    );
    console.log(table.slice(-(modes.length + 2)).join("\n"));
  }
}

if (!args["no-throughput"]) {
  // At 1280×720, the viewport's own size, and a capture's 1600×1200; the size is the canvas's
  // drawing buffer when the bench opened its first case.
  const throughput = results.throughput as Array<Record<string, unknown>>;
  const header = row(
    "case",
    "test",
    "size",
    "bounces",
    "ms/spp",
    "Mpath/s",
    "first ms",
    "build ms",
  );
  const lines = [header];
  for (const item of chosen.filter((entry) => entry.throughput)) {
    const opened = await bench<{ canvas: [number, number] }>("open", {
      packId: item.packId,
      ...(item.sceneId ? { sceneId: item.sceneId } : {}),
      ...(item.modelId ? { modelId: item.modelId } : {}),
    });
    const run = async (test: string, size: [number, number], settings: Record<string, unknown>) => {
      const stats = await bench<TraceStats>("throughput", {
        pose: item.pose,
        width: size[0],
        height: size[1],
        budgetMs: 2500,
        ...settings,
      });
      const pixels = size[0] * size[1];
      const msPerSpp = stats.gatherSamples > 0 ? stats.gatherMs / stats.gatherSamples : NaN;
      const pathsPerSecond = (stats.gatherSamples * pixels) / (stats.gatherMs / 1000);
      const result = {
        case: item.id,
        test,
        size,
        ...settings,
        msPerSpp,
        sppPerSecond: 1000 / msPerSpp,
        pathsPerSecond,
        msPerRound: stats.gatherMs / stats.rounds,
        stats,
      };
      throughput.push(result);
      save();
      lines.push(
        row(
          item.id,
          test,
          `${size[0]}x${size[1]}`,
          String(settings.bounces ?? 4),
          round(msPerSpp, 2),
          round(pathsPerSecond / 1e6, 1),
          Math.round(stats.firstRoundMs),
          round(stats.buildMs, 1),
        ),
      );
      console.log(lines.at(-1));
      return result;
    };
    // A fresh backend first: its first round compiles the kernels from nothing.
    await run("compile-wavefront", [1280, 720], { megakernel: false, bounces: 4 });
    // Cold builds every geometry's BVH; warm is what CatKit redoes when any object moves.
    await run("rebuild-cold", [1280, 720], { rebuild: "cold", bounces: 4 });
    await run("rebuild-warm", [1280, 720], { rebuild: "warm", bounces: 4 });
    const sizes: Array<[string, [number, number]]> = [
      ["720p", [1280, 720]],
      ["viewport", opened.canvas],
      ["capture", [1600, 1200]],
    ];
    for (const [name, size] of sizes)
      for (const bounces of [1, 2, 4]) await run(`wavefront-${name}`, size, { bounces });
    // CatKit caps paths in flight at a million; at capture size that is half the pixels.
    await run("wavefront-capture-allpaths", [1600, 1200], { bounces: 4, paths: 1600 * 1200 });
    await run("compile-megakernel", [1280, 720], { megakernel: true, bounces: 4 });
    for (const [name, size] of sizes)
      for (const bounces of [1, 2, 4])
        await run(`megakernel-${name}`, size, { megakernel: true, bounces });
  }
  table.push("", ...lines);
}

await bench("close");
results.gpuAfter = gpuState();
save();
console.log(`\n${table.join("\n")}`);
console.log(`\nGPU after: ${results.gpuAfter}\n${path.join(out, "results.json")}`);
socket.close();
