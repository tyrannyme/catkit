import { tool, type ToolSet } from "ai";
import { z } from "zod";
import {
  findReviewRender,
  getPack,
  readAsset,
  readAssetBytes,
  readModelBytes,
  saveReviewRender,
} from "../../src/main/store.ts";
import { inspectGlbComplexity } from "../../src/shared/glb-complexity.ts";
import {
  moduleVersion,
  selectedRevision,
  type Pack,
  type PackModel,
} from "../../src/shared/pack.ts";
import type { renderBlenderPreview } from "./blender-preview.ts";
import { glbPalette, type PaletteColor } from "./glb-palette.ts";
import { requestMentions } from "./review-request.ts";

/** Images the reviewer may open in one review: a sibling or two, a reference and a view. */
export const reviewImageCap = 6;
/** Model calls in one review: room to open images over a few turns, then answer. */
export const reviewSteps = 6;

/**
 * One review of several models shares a loop. Each extra candidate adds one image
 * it may open and room for one more reference, and the loop a step or two, so six
 * variants cost about a third of six separate reviews.
 */
export function reviewBudget(candidates: number) {
  const extra = Math.max(0, candidates - 1);
  return {
    images: reviewImageCap + extra,
    steps: reviewSteps + Math.min(extra, 2),
    references: 4 + Math.min(extra, 4),
  };
}

const views = {
  sheet: "review",
  front: "front",
  side: "side",
  back: "back",
  top: "top",
  "three-quarter": "perspective",
  contacts: "contacts",
  wireframe: "wireframe",
} as const;
export type ReviewView = keyof typeof views;
const viewNames: Partial<Record<ReviewView, string>> = {
  sheet: "review sheet",
  contacts: "close-ups",
  wireframe: "wireframe",
};

/** What the reviewer opened, so the chat and run reports can show what it compared. */
export type Consulted =
  | { kind: "model"; id: string; name: string; revisionId: string; view: ReviewView; path?: string }
  | { kind: "reference"; id: string; name: string; path: string };

/** "Chess Set – Neon" belongs to the "chess set" family. */
export function family(name: string): string | undefined {
  const stem = name
    .split(/\s[–—-]\s|:\s|\s\(/)[0]!
    .trim()
    .toLowerCase();
  return stem.length >= 3 && stem !== name.trim().toLowerCase() ? stem : undefined;
}

const statusText = { ready: "ready (approved)", "in-progress": "in progress", planned: "planned" };

// Keyed by the revision's file, which never changes, so each GLB is parsed once.
const measured = new Map<string, { triangles: number; size?: number[] } | null>();

function measure(packId: string, model: PackModel) {
  const revision = selectedRevision(model);
  if (!revision) return null;
  const key = `${packId}/${revision.path}`;
  if (!measured.has(key))
    try {
      const complexity = inspectGlbComplexity(readAssetBytes(packId, revision.path));
      measured.set(key, {
        triangles: complexity.triangles,
        ...(complexity.dimensions ? { size: complexity.dimensions } : {}),
      });
    } catch {
      measured.set(key, null);
    }
  return measured.get(key)!;
}

const palettes = new Map<string, PaletteColor[]>();

function paletteOf(packId: string, model: PackModel): PaletteColor[] {
  const revision = selectedRevision(model);
  if (!revision) return [];
  const key = `${packId}/${revision.path}`;
  if (!palettes.has(key))
    try {
      palettes.set(key, glbPalette(readAssetBytes(packId, revision.path)));
    } catch {
      palettes.set(key, []);
    }
  return palettes.get(key)!;
}

/** The models a candidate's style is judged against, with measurements from the GLBs. */
export type StyleContext = {
  models: Array<{ id: string; name: string }>;
  /** The pack style, brief or request names at least one, so the reviewer must open one. */
  named: boolean;
  /** Triangles, size and dominant base colours, the candidate's beside theirs. */
  measured: string;
};

const sizeText = (size?: number[]) =>
  size ? `${size.map((value) => value.toFixed(2)).join(" × ")} m` : "size not measured";
const colourText = (color: PaletteColor) =>
  `${color.hex} (s ${color.saturation.toFixed(2)}, v ${color.value.toFixed(2)}) ${Math.round(color.share * 100)}%`;
const rgbOf = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

/**
 * The models whose style a candidate must match: those the pack style, brief or
 * latest request names, then approved siblings of its family. The reviewer gets
 * their triangle counts, sizes and dominant base colours beside the candidate's,
 * measured from the GLBs, so a style mismatch is a number as well as a look.
 */
export function styleContext(
  pack: Pack,
  candidate: PackModel,
  bytes: Uint8Array,
  request?: string,
): StyleContext | undefined {
  const named = requestMentions(
    `${pack.styleNotes}\n${candidate.brief}\n${request ?? ""}`,
    pack,
    candidate.id,
  ).flatMap((mention) => pack.models.filter((model) => model.id === mention.id));
  const stem = family(candidate.name);
  const siblings = stem
    ? pack.models.filter(
        (model) =>
          model.id !== candidate.id && model.status === "ready" && family(model.name) === stem,
      )
    : [];
  const models = [...new Set([...named, ...siblings])]
    .filter((model) => measure(pack.id, model))
    .slice(0, 6);
  if (!models.length) return undefined;
  let own: { triangles: number; size?: number[]; palette: PaletteColor[]; painted: boolean };
  try {
    const complexity = inspectGlbComplexity(bytes);
    own = {
      triangles: complexity.triangles,
      ...(complexity.dimensions ? { size: complexity.dimensions } : {}),
      palette: glbPalette(bytes),
      painted: complexity.paintedMaterials > 0,
    };
  } catch {
    return undefined;
  }
  const facts = models.map((model) => ({
    name: model.name,
    ...measure(pack.id, model)!,
    palette: paletteOf(pack.id, model),
  }));
  const it = `"${candidate.name}"`;
  const counts = facts.map((item) => item.triangles);
  const [least, most] = [Math.min(...counts), Math.max(...counts)];
  const density =
    own.triangles > most * 1.25
      ? `${(own.triangles / most).toFixed(1)} times their most`
      : own.triangles < least * 0.8
        ? "below their least"
        : "within their range";
  const theirs = facts.flatMap((item) => item.palette);
  const offPalette = (color: PaletteColor) => {
    const rgb = rgbOf(color.hex);
    const nearest = theirs
      .map((other) => ({
        hex: other.hex,
        distance: Math.hypot(...rgbOf(other.hex).map((value, channel) => value - rgb[channel]!)),
      }))
      .sort((a, b) => a.distance - b.distance)[0];
    return nearest && nearest.distance > 40 ? `, off their palette, nearest ${nearest.hex}` : "";
  };
  const reach = (palette: PaletteColor[]) =>
    palette.length
      ? `saturation reaches ${Math.max(...palette.map((color) => color.saturation)).toFixed(2)} and value ${Math.max(...palette.map((color) => color.value)).toFixed(2)}`
      : "colours were not measured";
  const sources = [
    ...(named.length
      ? [
          `named by the pack style, brief or request: ${named.map((model) => `"${model.name}"`).join(", ")}`,
        ]
      : []),
    ...(siblings.length
      ? [`approved siblings: ${siblings.map((model) => `"${model.name}"`).join(", ")}`]
      : []),
  ];
  const measured = [
    `Style models (${sources.join("; ")}). Measured from the GLBs, theirs beside ${it}'s:`,
    `- Triangles: ${least === most ? least : `${least}–${most}`} (${facts.map((item) => `${item.name} ${item.triangles}`).join(", ")}); ${it} ${own.triangles}, ${density}.`,
    `- Size, wide × tall × deep: ${facts.map((item) => `${item.name} ${sizeText(item.size)}`).join("; ")}; ${it} ${sizeText(own.size)}.`,
    `- Dominant base colours by surface share, with HSV saturation (s) and value (v): ${facts.map((item) => `${item.name} ${item.palette.slice(0, 4).map(colourText).join(", ") || "not measured"}`).join("; ")}.`,
    `- ${it}: ${own.palette.map((color) => `${colourText(color)}${offPalette(color)}`).join("; ") || "not measured"}.`,
    `- Their ${reach(theirs)}; ${it}'s ${reach(own.palette)}.`,
    ...(own.painted
      ? [
          `- ${it} has a painted texture (catkit_paint_surface) instead of a palette atlas: colours the paint adds, such as stains, wear or moss the brief or request asks for, are intended, not palette drift. Judge the paint's colours and placement against the pack's style like any other.`,
        ]
      : []),
    "These measure, they don't judge: weigh them with the renders. Differences the brief or request asks for, such as a variant's colours, are expected.",
  ].join("\n");
  return {
    models: models.map(({ id, name }) => ({ id, name })),
    named: named.length > 0,
    measured,
  };
}

/**
 * A compact text index of the pack: every model's status, family, shared modules,
 * tags, triangles and size, and the references by name. The reviewer opens images
 * from it with its tools; no other model's pixels are sent up front.
 */
export function packIndex(pack: Pack, underReview: readonly string[]): string {
  const quoted = (items: Array<{ id: string; name: string }>) =>
    items.map((item) => `"${item.name.slice(0, 80)}" (${item.id})`).join(", ");
  // A large pack is cut at 40: the models under review, their families, then other
  // built models, which the reviewer can open; models with nothing built come last.
  const stems = new Set(
    pack.models
      .filter((model) => underReview.includes(model.id))
      .map((model) => family(model.name)),
  );
  const rank = (model: PackModel) => {
    if (underReview.includes(model.id)) return 0;
    const stem = family(model.name);
    if (stem && stems.has(stem)) return 1;
    return selectedRevision(model) ? 2 : 3;
  };
  const ordered = pack.models
    .map((model, index) => ({ model, index }))
    .sort((a, b) => rank(a.model) - rank(b.model) || a.index - b.index)
    .map(({ model }) => model);
  const lines = ordered.slice(0, 40).map((model) => {
    const stem = family(model.name);
    const modules = Object.entries(selectedRevision(model)?.modules ?? {});
    const facts = measure(pack.id, model);
    const [width, height, depth] = facts?.size ?? [];
    return [
      `- "${model.name.slice(0, 80)}" (${model.id}): ${underReview.includes(model.id) ? "under review" : statusText[model.status]}`,
      ...(selectedRevision(model) ? [] : ["nothing built yet"]),
      ...(stem ? [`family "${stem}"`] : []),
      ...(modules.length
        ? [`imports ${modules.map(([name, path]) => `${name}@${moduleVersion(path)}`).join(", ")}`]
        : []),
      ...(model.tags.length ? [`tags ${model.tags.slice(0, 6).join(", ")}`] : []),
      ...(facts ? [`${facts.triangles} triangles`] : []),
      ...(width !== undefined
        ? [`${width.toFixed(2)} wide × ${height!.toFixed(2)} tall × ${depth!.toFixed(2)} deep m`]
        : []),
      ...(model.references.length ? [`references ${quoted(model.references.slice(0, 4))}`] : []),
    ].join("; ");
  });
  const more =
    pack.models.length > lines.length
      ? [`…and ${pack.models.length - lines.length} more models.`]
      : [];
  const references = pack.references.length
    ? [`Pack references: ${quoted(pack.references.slice(0, 12))}.`]
    : [];
  return [...lines, ...more, ...references].join("\n");
}

type Render = typeof renderBlenderPreview;
type Opened = { text: string; base64: string; mediaType: string };

const output = (output: Opened) => ({
  type: "content" as const,
  value: [
    { type: "text" as const, text: output.text },
    {
      type: "file" as const,
      data: { type: "data" as const, data: output.base64 },
      mediaType: output.mediaType,
    },
  ],
});

/**
 * The reviewer's tools: other models' renders and reference images. Images are
 * capped per review, renders come from the revision's saved review images or a
 * per-revision cache before Blender, and every opened image is recorded.
 */
export function reviewerTools(options: {
  packId: string;
  candidates: readonly PackModel[];
  /**
   * Images already in the prompt with their numbers: references by id, and the
   * candidates' renders as "<model id>/sheet" or "<model id>/contacts".
   */
  shown: Map<string, number>;
  render: Render;
  readReference?: (id: string, path: string) => string;
  /** Images it may open; reviewImageCap for one candidate. */
  cap?: number;
}): { tools: ToolSet; consulted: Consulted[] } {
  const { packId, candidates, shown, render, cap = reviewImageCap } = options;
  const consulted: Consulted[] = [];
  const opened = new Set<string>();
  // Counted before awaiting, so parallel calls in one step share the cap.
  const open = async (key: string, load: () => Promise<Opened>) => {
    if (opened.has(key)) throw new Error("You already opened this image in this review.");
    if (opened.size >= cap)
      throw new Error(
        `This review has opened ${cap} images, the most it may. Decide from what you have.`,
      );
    opened.add(key);
    try {
      return await load();
    } catch (cause) {
      opened.delete(key);
      throw cause;
    }
  };
  const tools = {
    view_model: tool({
      description: `Show a pack model's selected revision, rendered like the models under review: "sheet" is the review sheet (perspective, front, side, back and low three-quarter views); "contacts" is the close-ups of openings, crossings, gaps, coincident faces and colour seams; "wireframe" is a perspective view of the exported triangles as dark lines on grey clay; the other views are one image each. Use it for other models, such as an approved sibling or a model the request names, or for another view of a model under review. Each image counts toward the ${cap} a review may open.`,
      inputSchema: z.object({
        modelId: z.string().describe("A model's id from the pack index, or its exact name."),
        view: z.enum(Object.keys(views) as [ReviewView, ...ReviewView[]]).nullish(),
      }),
      async execute({ modelId, view: chosen }, { abortSignal }) {
        const view = chosen ?? "sheet";
        const pack = getPack(packId);
        const model =
          pack.models.find((item) => item.id === modelId) ??
          pack.models.find(
            (item) => item.name.trim().toLowerCase() === modelId.trim().toLowerCase(),
          );
        if (!model)
          throw new Error(`No model "${modelId}" in this pack; use an id from the pack index.`);
        const revision = selectedRevision(model);
        if (!revision) throw new Error(`"${model.name}" has nothing built yet.`);
        const given = shown.get(`${model.id}/${view}`);
        if (given)
          throw new Error(
            `${view === "sheet" ? "The review sheet" : "The close-ups"} of "${model.name}" ${view === "sheet" ? "is" : "are"} image ${given} above.`,
          );
        return open(`${model.id}/${revision.id}/${view}`, async () => {
          let path = findReviewRender(packId, model.id, revision.id, views[view]);
          let base64 = path ? readAssetBytes(packId, path).toString("base64") : "";
          if (!path) {
            const rendered = await render({
              model: readModelBytes(packId, model.id, revision.id),
              userPrompt: `Reviewer comparison view of ${model.name}`,
              view: views[view],
              ...(abortSignal ? { abortSignal } : {}),
            });
            base64 = rendered.previewBase64;
            try {
              path = saveReviewRender(packId, model.id, revision.id, views[view], base64);
            } catch {
              // An unsaved render costs only the next review's cache hit.
            }
          }
          consulted.push({
            kind: "model",
            id: model.id,
            name: model.name,
            revisionId: revision.id,
            view,
            ...(path ? { path } : {}),
          });
          const approval = candidates.some((item) => item.id === model.id)
            ? "under review"
            : model.status === "ready"
              ? "ready: an approved example"
              : `${statusText[model.status]}: not approved, so never the standard`;
          return {
            text: `"${model.name}" (${approval}), ${viewNames[view] ?? `${view} view`}.`,
            base64,
            mediaType: "image/png",
          };
        });
      },
      toModelOutput: ({ output: opened }) => output(opened),
    }),
    view_reference: tool({
      description: `Show a pack or model reference image by its id from the pack index. Each image counts toward the ${cap} a review may open.`,
      inputSchema: z.object({ referenceId: z.string() }),
      async execute({ referenceId }) {
        const image = shown.get(referenceId);
        if (image) throw new Error(`That reference is image ${image} above.`);
        const pack = getPack(packId);
        const owner = pack.models.find((model) =>
          model.references.some((item) => item.id === referenceId),
        );
        const reference = [...pack.references, ...(owner?.references ?? [])].find(
          (item) => item.id === referenceId,
        );
        if (!reference)
          throw new Error(
            `No reference "${referenceId}" in this pack; use an id from the pack index.`,
          );
        return open(`reference/${reference.id}`, async () => {
          const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s.exec(
            options.readReference?.(reference.id, reference.path) ??
              readAsset(packId, reference.path),
          );
          if (!match) throw new Error(`"${reference.name}" is not a supported image.`);
          consulted.push({
            kind: "reference",
            id: reference.id,
            name: reference.name,
            path: reference.path,
          });
          return {
            text: `${owner ? `Model reference of "${owner.name}"` : "Pack reference"} "${reference.name}". ${reference.note.slice(0, 400)}`,
            base64: match[2]!,
            mediaType: match[1]!,
          };
        });
      },
      toModelOutput: ({ output: opened }) => output(opened),
    }),
  };
  return { tools, consulted };
}
