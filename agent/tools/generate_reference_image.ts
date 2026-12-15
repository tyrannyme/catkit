import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { selectedImageModel } from "../lib/agent-roles.ts";
import { generateConceptImage } from "../lib/image-generation.ts";
import { paidGenerationApproval } from "../lib/paid-generations.ts";
import {
  generationReferenceCount,
  generationReferencesSchema,
} from "../lib/generation-references.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  description:
    "Generate one concept image through OpenRouter, save it as a pack or model reference, and return the image for visual review. This is a paid external generation: the user approves each call unless they pre-approved paid generations in their message context. Use modelId: null for a pack reference or an existing model ID for a model reference. Match an existing asset family by attaching stored referenceIds, saved playground capturePaths, or modelImages (automatically rendered from selected GLBs). Up to four images total, sent in that order. In the prompt explain which image supplies style versus shape. The user chooses the image model in CatKit's agent setup; the result names the one used.",
  approval: paidGenerationApproval,
  inputSchema: z
    .object({
      packId: z.string().uuid(),
      modelId: z
        .string()
        .uuid()
        .nullable()
        .default(null)
        .describe(
          "Destination model ID from this pack, or null for a pack reference. Omit or use null to save to the pack; never fabricate an ID.",
        ),
      name: z.string().min(1),
      prompt: z.string().min(1),
      ...generationReferencesSchema.shape,
    })
    .refine((input) => generationReferenceCount(input) <= 4, {
      message:
        "Use at most four reference images in total across references, captures, and models.",
    }),
  async execute({ packId, modelId, name, prompt, ...referenceInput }, ctx) {
    writablePack(packId);
    return generateConceptImage({
      packId,
      modelId,
      name,
      prompt,
      // The user's choice from the message; the MCP server, which has none, uses the default.
      imageModel: selectedImageModel(),
      references: referenceInput,
      signal: ctx.abortSignal,
    });
  },
  toModelOutput({ base64, mime, ...reference }) {
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify(reference)),
      toolOutputPart.file(base64, { mediaType: mime }),
    ]);
  },
});
