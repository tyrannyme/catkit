/**
 * What CatKit knows about Tripo's API: model versions, credit prices and the
 * provenance a revision keeps. Sources and dates are in docs/tripo.md.
 */

/** Tripo bills in credits; $0.01 each (https://developers.tripo3d.ai/en/pricing). */
export const tripoCreditUsd = 0.01;

/** Tripo's apiv3. See docs/tripo.md. */
export const tripoApiBase = "https://openapi.tripo3d.ai/v3";

/** Spendable credits, and credits held by running tasks. */
export type TripoBalance = { balance: number; frozen: number };

/** The balance in `GET /account/balance`'s data, or undefined if it isn't one. */
export function readTripoBalance(data: unknown): TripoBalance | undefined {
  const record = data && typeof data === "object" ? (data as Record<string, unknown>) : undefined;
  const number = (value: unknown) => {
    const parsed = typeof value === "string" ? Number(value) : value;
    return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : undefined;
  };
  const balance = number(record?.balance);
  return balance === undefined ? undefined : { balance, frozen: number(record?.frozen) ?? 0 };
}

/** What a task would leave, and whether the balance covers it. Unknown costs pass. */
export function tripoSpendCheck(
  { balance }: TripoBalance,
  credits: number | null,
): { after: number | null; short: boolean } {
  if (credits === null) return { after: null, short: false };
  return { after: balance - credits, short: credits > balance };
}

export const tripoGenerationModels = [
  "P2-20260801",
  "P1-20260311",
  "v3.1-20260211",
  "v3.0-20250812",
  "v2.5-20250123",
] as const;
export type TripoGenerationModel = (typeof tripoGenerationModels)[number];

/**
 * The default for new models: P2, Tripo's game-asset model with native quad topology
 * (the web app's "Smart Mesh"). The H series' dense triangle soup needed retopology before
 * it could be rigged or used in a game; v3.1 stays the choice for high-detail sculpts.
 */
export const defaultTripoModel: TripoGenerationModel = "P2-20260801";

export const isPSeries = (model: string) => model.startsWith("P");

export type TripoTextureQuality = "standard" | "detailed" | "extreme";

/** Names CatKit shows for Tripo's task types. */
export const tripoTaskLabels: Record<string, string> = {
  text_to_model: "Text to 3D",
  image_to_model: "Image to 3D",
  multiview_to_model: "Multiview to 3D",
  texture_model: "Texture",
  convert_model: "Convert",
  highpoly_to_lowpoly: "Retopology",
  animate_rig: "Rig",
  animate_retarget: "Animation",
};

/** The tools that call Tripo, and so ask for paid approval and report credits. */
export const tripoToolNames = ["generate_3d_model", "process_3d_model"] as const;
export const isTripoTool = (name: string | undefined): boolean =>
  tripoToolNames.includes(name as (typeof tripoToolNames)[number]);

export type TripoGenerationPlan = {
  source: "text" | "image" | "multiview";
  model: string;
  texture: boolean;
  textureQuality: TripoTextureQuality;
  /** Ultra geometry (H series, v3.0 and later). */
  detailedGeometry: boolean;
  quad: boolean;
  smartLowPoly: boolean;
  generateParts: boolean;
};

/**
 * Credits a generation costs, from the pricing page: H series 10/20 (text) or
 * 20/30 (image, multiview) without/with standard texture, plus add-ons; P series 100
 * without texture and 110/120/130 for standard/detailed/extreme. An estimate:
 * Tripo reports the credits it actually charged (`credits_consumed`).
 */
export function estimateGenerationCredits(plan: TripoGenerationPlan): number {
  const texture = plan.texture;
  if (isPSeries(plan.model)) {
    const extra = { standard: 10, detailed: 20, extreme: 30 }[plan.textureQuality];
    return 100 + (texture ? extra : 0) + (plan.quad ? 5 : 0);
  }
  const withTexture = plan.source === "text" ? 20 : 30;
  const bare = plan.source === "text" ? 10 : 20;
  let credits = texture ? withTexture : bare;
  if (texture && plan.textureQuality === "detailed") credits += 10;
  if (texture && plan.textureQuality === "extreme") credits += 20;
  if (plan.detailedGeometry) credits += 20;
  if (plan.quad) credits += 5;
  if (plan.smartLowPoly) credits += 10;
  if (plan.generateParts) credits += 20;
  return credits;
}

export type TripoProcessPlan =
  | { operation: "texture"; textureQuality: TripoTextureQuality }
  | {
      operation: "convert";
      /** Any option that triggers the advanced price: face limit, quad, texture size, pivot… */
      advanced: boolean;
    }
  | { operation: "retopology"; algorithm: "v1.0" | "v2.0" | "v3.0"; quad: boolean }
  | { operation: "rig"; animations: number };

/** Credits for post-processing: texture 10/20/30, convert 5/10, retopology 10–40, rig 25 + 10 per animation. */
export function estimateProcessCredits(plan: TripoProcessPlan): number {
  switch (plan.operation) {
    case "texture":
      return { standard: 10, detailed: 20, extreme: 30 }[plan.textureQuality];
    case "convert":
      return plan.advanced ? 10 : 5;
    case "retopology":
      return plan.algorithm === "v3.0"
        ? plan.quad
          ? 40
          : 35
        : plan.algorithm === "v2.0"
          ? 30
          : 10;
    case "rig":
      return 25 + 10 * plan.animations;
  }
}

export const creditsToUsd = (credits: number) => Math.round(credits * tripoCreditUsd * 100) / 100;

export const formatCredits = (credits: number) =>
  `${Number.isInteger(credits) ? credits : credits.toFixed(2)} ${credits === 1 ? "credit" : "credits"}`;

/**
 * Credits the approval card and the MCP prompt show for a call, read from the
 * tool's input. Null when the input doesn't say enough to price it.
 */
export function estimateToolCredits(
  toolName: string,
  input: Record<string, unknown> | undefined,
): number | null {
  if (!input) return null;
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  const flag = (key: string, fallback: boolean) =>
    typeof input[key] === "boolean" ? (input[key] as boolean) : fallback;
  const quality = (): TripoTextureQuality => {
    const value = text("textureQuality");
    return value === "detailed" || value === "extreme" ? value : "standard";
  };
  if (toolName === "generate_3d_model") {
    // Collecting an earlier task charges nothing new.
    if (text("collectTaskId")) return 0;
    const source = text("source");
    if (source !== "text" && source !== "image" && source !== "multiview") return null;
    return estimateGenerationCredits({
      source,
      model: text("model") || defaultTripoModel,
      texture: flag("texture", true),
      textureQuality: quality(),
      detailedGeometry: flag("detailedGeometry", false),
      quad: false,
      smartLowPoly: flag("smartLowPoly", false),
      generateParts: false,
    });
  }
  if (toolName === "process_3d_model") {
    switch (text("operation")) {
      case "texture":
        return estimateProcessCredits({ operation: "texture", textureQuality: quality() });
      case "convert": {
        const advanced =
          input.topology === "quad" ||
          typeof input.faceLimit === "number" ||
          typeof input.textureSize === "number" ||
          flag("pivotToCenterBottom", false) ||
          flag("flattenBottom", false) ||
          typeof input.scaleFactor === "number";
        return estimateProcessCredits({ operation: "convert", advanced });
      }
      case "retopology":
        return estimateProcessCredits({
          operation: "retopology",
          algorithm: "v3.0",
          quad: input.topology === "quad",
        });
      case "rig":
        return estimateProcessCredits({
          operation: "rig",
          animations: Array.isArray(input.animations) ? input.animations.length : 0,
        });
    }
  }
  return null;
}

/** What a revision remembers about the Tripo task that made it. */
export interface TripoProvenance {
  taskId: string;
  /** Tripo's task type, such as image_to_model or texture_model. */
  type: string;
  /** The generation or processing model version the task ran. */
  modelVersion?: string;
  /** What went in: prompt, the pack references and views, or the revision processed. */
  inputs: {
    prompt?: string;
    negativePrompt?: string;
    referenceIds?: string[];
    /** Which reference filled which view of a multiview task. */
    views?: Record<string, string>;
    /** The revision a post-processing task ran on, and the Tripo task it reused. */
    sourceRevisionId?: string;
    sourceTaskId?: string;
  };
  /** The task's options that differ from Tripo's defaults, for rerunning it. */
  options?: Record<string, string | number | boolean>;
  /** Credits Tripo reported charging; absent when it did not report them. */
  credits?: number;
  usd?: number;
  createdAt: string;
}

/** One line for the model's version panel: who made it, how and for what. */
export function tripoProvenanceSummary(tripo: TripoProvenance): string {
  return [
    "Tripo",
    tripoTaskLabels[tripo.type] ?? tripo.type,
    tripo.modelVersion,
    tripo.credits === undefined
      ? undefined
      : `${formatCredits(tripo.credits)} ($${(tripo.usd ?? creditsToUsd(tripo.credits)).toFixed(2)})`,
    `task ${tripo.taskId.slice(0, 8)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}
