/** Concept images use this OpenRouter model unless the user chose another. */
export const defaultImageModel = "openai/gpt-image-2.5-sunburst";

/** A model in OpenRouter's Images API list. */
export interface OpenRouterImageModel {
  id: string;
  name: string;
  architecture?: { input_modalities?: string[] };
  supported_parameters?: Record<string, unknown>;
}

/** What the Concept images picker shows and generation checks before paying. */
export type ImageModelInfo = {
  id: string;
  name: string;
  /** Takes image input through the Images API's `input_references`. */
  acceptsReferences: boolean;
  maxReferences: number | null;
  /** Aspect ratios (such as "16:9") the model lists in `supported_parameters`; empty when it lists none. */
  aspectRatios: string[];
};

/** The values a `supported_parameters` entry offers, in whichever list key OpenRouter used. */
function parameterValues(entry: unknown): string[] {
  if (!entry || typeof entry !== "object") return [];
  const record = entry as Record<string, unknown>;
  const list = [record.values, record.enum, record.options].find(Array.isArray) as
    | unknown[]
    | undefined;
  return (list ?? []).filter(
    (value): value is string => typeof value === "string" && /^\d{1,2}:\d{1,2}$/.test(value),
  );
}

export function imageModelInfo(model: OpenRouterImageModel): ImageModelInfo {
  const references = model.supported_parameters?.input_references as { max?: unknown } | undefined;
  return {
    id: model.id,
    name: model.name || model.id,
    acceptsReferences:
      (model.architecture?.input_modalities?.includes("image") ?? false) && Boolean(references),
    maxReferences: typeof references?.max === "number" ? references.max : null,
    aspectRatios: parameterValues(model.supported_parameters?.aspect_ratio),
  };
}

/** An OpenRouter model ID such as `openai/gpt-image-2.5-sunburst`, if `value` is one. */
export function imageModelId(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 120 && /^[\w.-]+\/[\w.:-]+$/.test(value)
    ? value
    : undefined;
}
