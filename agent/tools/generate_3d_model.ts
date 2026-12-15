import { defineTool } from "../lib/define-tool.ts";
import { writablePack } from "../lib/pack-access.ts";
import { paidGenerationApproval } from "../lib/paid-generations.ts";
import { generate3dModelInput, generateTripoModel } from "../lib/tripo-generation.ts";
import { tripoRevisionOutput } from "../lib/tripo-model.ts";

export { generate3dModelInput };
export { generationPlan } from "../../src/shared/tripo-generation.ts";

const orientationAdvice =
  "A Tripo result is a starting point, not a finished asset. Check its orientation (front must face +Z in the GLB), real-world scale, pivot at the bottom centre and triangle count against the brief, then fix them with blender_refine_model code on this revision (rotate/scale/apply, decimate, or restyle into the pack palette). Then run the review.";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Generate a 3D model with Tripo (paid external AI: credits at $0.01) from a prompt, one pack reference image, or several views of the same object, and save the GLB as a new revision of a pack model with its provenance (task ID, version, inputs, cost). The user approves each call unless they pre-approved paid generations; the approval card shows the credits and dollars. Use it for organic, complex or hard-to-block-out shapes (creatures, characters, plants, rocks, sculpted props) and to match a concept image quickly; build simple, hard-surface or palette-bound low-poly assets in Blender instead. The result keeps Tripo's textures: it is a textured starting point of unknown proportions, orientation, pivot and scale, not a finished asset. It returns the exported size, the automatic checks and a render; then fix and restyle it with blender_refine_model code, and use process_3d_model for Tripo's own retexture, retopology, conversion and rigging. Waits up to timeoutSeconds. If waiting stops (timeout or cancellation) Tripo may still finish and charge the task, and the error names its task ID: save it later with collectTaskId rather than generating again. The user's Tripo key is set under Settings → Connections.",
  approval: paidGenerationApproval,
  inputSchema: generate3dModelInput,
  async execute(input, ctx) {
    writablePack(input.packId);
    const result = await generateTripoModel(input, { signal: ctx.abortSignal });
    return "alreadySaved" in result ? result : { ...result, next: orientationAdvice };
  },
  toModelOutput: tripoRevisionOutput,
});
