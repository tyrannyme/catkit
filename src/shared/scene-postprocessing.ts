import { z } from "zod";

/** Optional so older scenes retain their original rendering until effects are enabled. */
export const postprocessingSchema = z
  .object({
    enabled: z.boolean().optional(),
    bloomStrength: z.number().finite().min(0).max(2).optional(),
    bloomThreshold: z.number().finite().min(0).max(3).optional(),
    bloomRadius: z.number().finite().min(0).max(1).optional(),
    ambientOcclusion: z.number().finite().min(0).max(2).optional(),
    aoRadius: z.number().finite().min(0.01).max(2).optional(),
    vignette: z.number().finite().min(0).max(1).optional(),
    saturation: z.number().finite().min(0).max(2).optional(),
    contrast: z.number().finite().min(0.5).max(1.5).optional(),
    depthOfField: z.boolean().optional().describe("Lens blur; needs enabled."),
    focusDistance: z
      .number()
      .finite()
      .min(0.1)
      .max(200)
      .optional()
      .describe("World units along the camera's view."),
    aperture: z
      .number()
      .finite()
      .min(0)
      .max(1)
      .optional()
      .describe("0 keeps everything sharp, 1 is the shallowest focus."),
    maxBlur: z
      .number()
      .finite()
      .min(0)
      .max(40)
      .optional()
      .describe("Bokeh radius in pixels at 1080p."),
  })
  .strict();

export type ScenePostprocessing = z.infer<typeof postprocessingSchema>;
export type ResolvedPostprocessing = {
  [Key in keyof ScenePostprocessing]-?: NonNullable<ScenePostprocessing[Key]>;
};

export function resolvePostprocessing(settings?: ScenePostprocessing): ResolvedPostprocessing {
  return {
    enabled: settings?.enabled ?? false,
    bloomStrength: settings?.bloomStrength ?? 0.25,
    bloomThreshold: settings?.bloomThreshold ?? 1,
    bloomRadius: settings?.bloomRadius ?? 0.45,
    ambientOcclusion: settings?.ambientOcclusion ?? 0.6,
    aoRadius: settings?.aoRadius ?? 0.25,
    vignette: settings?.vignette ?? 0.18,
    saturation: settings?.saturation ?? 1,
    contrast: settings?.contrast ?? 1,
    depthOfField: settings?.depthOfField ?? false,
    focusDistance: settings?.focusDistance ?? 10,
    aperture: settings?.aperture ?? 0.35,
    maxBlur: settings?.maxBlur ?? 16,
  };
}
