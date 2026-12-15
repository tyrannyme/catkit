import { budgetSourceLabel, type TriangleBudget } from "./triangle-budget.ts";
import {
  defaultTripoModel,
  estimateGenerationCredits,
  isPSeries,
  type TripoGenerationPlan,
  type TripoTextureQuality,
} from "./tripo.ts";

const viewNames = ["front", "left", "back", "right"] as const;
export type TripoView = (typeof viewNames)[number];

/** What a generation asks for, as the agent tool and the Generate with Tripo dialog both state it. */
export type TripoGenerationInput = {
  source?: "text" | "image" | "multiview" | null | undefined;
  prompt?: string | null | undefined;
  referenceId?: string | null | undefined;
  views?: Array<{ view: TripoView; referenceId: string }> | null | undefined;
  model?: string | null | undefined;
  texture?: boolean | null | undefined;
  textureQuality?: TripoTextureQuality | null | undefined;
  detailedGeometry?: boolean | null | undefined;
  faceLimit?: number | null | undefined;
  smartLowPoly?: boolean | null | undefined;
};

/** The triangle limits Tripo accepts for a model version. */
export function tripoFaceLimitRange(
  model: string,
  smartLowPoly: boolean | null | undefined,
): [number, number] {
  if (smartLowPoly) return [500, 20_000];
  if (model === "P1-20260311") return [50, 20_000];
  if (model === "P2-20260801") return [48, 50_000];
  return [
    1,
    model === "v3.1-20260211" ? 1_500_000 : model === "v3.0-20250812" ? 1_000_000 : 500_000,
  ];
}

/** Whether a version takes the v3.0-and-later options (texture quality, ultra geometry, smart low poly). */
export const tripoVersion3 = (model: string) => isPSeries(model) || !model.startsWith("v2.");

/** The limit a generation starts at: the budget, held within what the version accepts. */
export const startingFaceLimit = (
  budget: number,
  model: string,
  smartLowPoly?: boolean | null,
): number => {
  const [low, high] = tripoFaceLimitRange(model, smartLowPoly);
  return Math.min(high, Math.max(low, budget));
};

/** The plan for pricing and the body for Tripo, from the input. Throws before anything is paid. */
export function generationPlan(input: TripoGenerationInput, budget: TriangleBudget) {
  const source = input.source;
  if (!source)
    throw new Error("Choose a source (text, image or multiview), or send collectTaskId.");
  const model = input.model ?? defaultTripoModel;
  const pSeries = isPSeries(model);
  const version3 = tripoVersion3(model);
  const texture = input.texture ?? true;
  const quality = texture ? (input.textureQuality ?? "standard") : "standard";
  if (quality !== "standard" && !version3)
    throw new Error("Detailed and extreme textures need model v3.0 or later.");
  if (input.detailedGeometry && (pSeries || !version3))
    throw new Error("Ultra geometry (detailedGeometry) needs an H series model, v3.0 or later.");
  if (input.smartLowPoly && (pSeries || !version3))
    throw new Error(
      "smartLowPoly needs an H series model, v3.0 or later. P series models already make clean low-poly.",
    );
  const [low, high] = tripoFaceLimitRange(model, input.smartLowPoly);
  // Left to itself, Tripo made a 1.5 million triangle barrel; a game asset starts at its budget,
  // as far as this Tripo model can go.
  const faceLimit = input.faceLimit ?? Math.min(high, Math.max(low, budget.triangles));
  if (faceLimit < low || faceLimit > high)
    throw new Error(
      `faceLimit for ${model}${input.smartLowPoly ? " with smartLowPoly" : ""} must be ${low.toLocaleString("en-US")}–${high.toLocaleString("en-US")}.`,
    );
  if (source === "text" && !input.prompt) throw new Error("Text generation needs a prompt.");
  if (source === "image" && !input.referenceId)
    throw new Error("Image generation needs a referenceId.");
  if (source === "multiview") {
    const seen = new Set<string>();
    for (const { view } of input.views ?? []) {
      if (seen.has(view)) throw new Error(`The ${view} view is listed twice.`);
      seen.add(view);
    }
    if (!seen.has("front") || seen.size < 2)
      throw new Error("Multiview needs a front view and at least one other view.");
  }
  const plan: TripoGenerationPlan = {
    source,
    model,
    texture,
    textureQuality: quality,
    detailedGeometry: Boolean(input.detailedGeometry),
    quad: false,
    smartLowPoly: Boolean(input.smartLowPoly),
    generateParts: false,
  };
  const clamped = input.faceLimit == null && faceLimit !== budget.triangles;
  return {
    plan,
    estimate: estimateGenerationCredits(plan),
    model,
    texture,
    quality,
    faceLimit,
    ...(clamped
      ? {
          note: `The ${budgetSourceLabel[budget.source]} is ${budget.triangles.toLocaleString("en-US")} triangles, outside ${model}'s range, so Tripo was asked for ${faceLimit.toLocaleString("en-US")}. Decimate or retopologize toward the budget afterwards.`,
        }
      : {}),
  };
}

/** Credits a request is estimated at, from what the dialog and the tool both send; null when it names no source. */
export function requestCredits(input: {
  source?: "text" | "image" | "multiview" | null | undefined;
  model?: string | null | undefined;
  texture?: boolean | null | undefined;
  textureQuality?: TripoTextureQuality | null | undefined;
  detailedGeometry?: boolean | null | undefined;
  smartLowPoly?: boolean | null | undefined;
}): number | null {
  if (!input.source) return null;
  const texture = input.texture ?? true;
  return estimateGenerationCredits({
    source: input.source,
    model: input.model ?? defaultTripoModel,
    texture,
    textureQuality: texture ? (input.textureQuality ?? "standard") : "standard",
    detailedGeometry: Boolean(input.detailedGeometry),
    quad: false,
    smartLowPoly: Boolean(input.smartLowPoly),
    generateParts: false,
  });
}
