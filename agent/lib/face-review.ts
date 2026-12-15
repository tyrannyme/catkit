import { parseGlb } from "../../src/shared/glb.ts";
import { faceFeatures, type FaceReview } from "../../src/shared/model-review.ts";
import type { PackModel } from "../../src/shared/pack.ts";

export function characterTag(model: PackModel) {
  return model.tags.some((tag) =>
    /^(?:characters?|humanoids?|npc|creatures?|portrait)$/i.test(tag.trim()),
  );
}

/** Prefer evidence in the export. A tag also covers static, merged or unusually named characters. */
export function needsPortrait(model: PackModel, bytes: Uint8Array, expressions: string[]) {
  if (model.acceptance?.skeleton === "humanoid" || characterTag(model)) return true;
  if (expressions.some((name) => /blink|smile|brow|jaw|mouth|viseme|frown/i.test(name)))
    return true;
  const {
    nodes = [],
    meshes = [],
    skins = [],
  } = parseGlb(bytes).document as {
    nodes?: { name?: string; mesh?: number }[];
    meshes?: { name?: string }[];
    skins?: { joints?: number[] }[];
  };
  const joints = new Set(skins.flatMap((skin) => skin.joints ?? []));
  const head = /(?:^|[ ._:/-]|mixamorig)head(?:\.\d+)?$/i;
  return nodes.some(
    (node, index) =>
      (joints.has(index) && head.test(node.name ?? "")) ||
      (node.mesh !== undefined &&
        [node.name, meshes[node.mesh]?.name].some((name) => /^head(?:\.\d+)?$/i.test(name ?? ""))),
  );
}

export const faceRules = `For each model with a portrait, include a "face" object in its own verdict. Inspect the front and BOTH three-quarter views against the whole model and any colour atlas. Check forehead stripes and mirrored rows, doubled brows, gaps or clipping at hair and hat edges, eye alignment, nose and mouth paint, ears and the join at the neck. Respect stylisation, deliberate asymmetry and animal markings. Judge visible faults on the surface, never unused atlas pixels. Give each key separately: ${faceFeatures.join(", ")}. Each value must be "clean", "defect: <specific visible fault>" or "hidden: <why covered or absent by design>". Hidden is only for intentionally absent or covered features. If the framing prevents inspection, report the problem rather than certifying the feature. Report each facial fault once, under its most specific face key. CatKit adds it to the defect list automatically. Use "defects" only for other problems, with [] if there are none. Omit face for models without portraits.`;

export function readFace(value: unknown): FaceReview | undefined {
  if (!value || typeof value !== "object") return undefined;
  const face = {} as FaceReview;
  for (const feature of faceFeatures) {
    const item = (value as Record<string, unknown>)[feature];
    if (typeof item !== "string") return undefined;
    const finding = item.trim();
    if (finding !== "clean" && !/^(defect|hidden):\s*\S/.test(finding)) return undefined;
    face[feature] = finding.slice(0, 240);
  }
  return face;
}
