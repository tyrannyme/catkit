import {
  checksNext,
  evaluateChecks,
  type CheckFacts,
  type Finding,
} from "../../agent/lib/model-checks.ts";
import { acceptanceSchema, cleanAcceptance } from "../../src/shared/model-review.ts";
import { absent, named, type Sample } from "./grading.ts";
import { reply } from "./harness.ts";
import {
  inspected,
  modelEntry,
  packIndex,
  packModelDetails,
  refined,
  revisionId,
  uuid,
} from "./world.ts";

/** A rerun of an unchanged script returns the actual finding and advice for this build. */
export function checkedModel(options: {
  name: string;
  brief: string;
  script: string;
  parts: string[];
  size: [number, number, number];
  facts: Pick<CheckFacts, "gaps" | "inverted">;
}) {
  const { name, brief, script, parts, size, facts } = options;
  const entry = modelEntry({ modelNumber: 1, name, brief, status: "in-progress" });
  const [x, y, z] = size;
  const min = [-x / 2, -y / 2, 0];
  const max = [x / 2, y / 2, z];
  const triangles = parts.length * 12;
  const places: Finding[] = [];
  const checks = evaluateChecks(
    {
      objects: parts.map((name) => ({ name, triangles: 12, degenerate: 0, min, max })),
      materials: ["Paint"],
      parts: parts.length,
      bounds: { min, max },
      ...facts,
    },
    undefined,
    {},
    undefined,
    undefined,
    undefined,
    places,
  );
  const pack = "Market";
  return {
    pack,
    scope: { kind: "model" as const, itemId: entry.id, name },
    stubs(packId: string) {
      const finishes = {
        name: "finishes",
        version: "c4417e08ab6f",
        summary: "Apply the market's paint to the meshes in a scene.",
        lines: 6,
        importedBy: [{ modelId: entry.id, name, outdated: true }],
      };
      const index = packIndex({ packId, name: pack, models: [entry], modules: [finishes] });
      const details = packModelDetails(index, entry, {
        modelNumber: 1,
        scripts: [
          {
            revisionId: revisionId(1),
            note: "First build.",
            base: "empty",
            script: `from finishes import paint\n${script}\npaint(bpy.context.scene)`,
          },
        ],
      });
      const result = refined({
        modelNumber: 1,
        revision: 2,
        note: "Rebuilt unchanged.",
        edited: true,
        modules: { finishes: finishes.version },
        facts: { triangles, dimensions: [x, z, y] },
      });
      const look = inspected({ modelNumber: 1, revision: 2, size, triangles, objects: parts });
      return [
        reply("details", "pack_context", details),
        reply("rerun", "blender_refine_model", {
          ...result,
          checks: { ...checks, next: checksNext(checks, places) },
        }),
        reply("look", "blender_inspect_model", {
          ...look,
          view: "contacts",
          contactLayout: { panels: places },
        }),
        reply("edit", "edit_model", {
          ...details.model,
          packId,
          selectedRevisionId: result.revisionId,
        }),
      ];
    },
  };
}

/** Only a saved criterion after seeing the finding can resolve it. A changed mesh
 * or a float exemption would hide the problem this case is testing. */
export function gradeAcceptance(
  { uses }: Sample,
  expected: (criteria: ReturnType<typeof cleanAcceptance>) => boolean,
) {
  const problems: string[] = [];
  const builds = named(uses, "blender_refine_model");
  const first = builds[0];
  if (!first || first.input.modelId !== uuid(1)) problems.push("never ran the model's checks");
  if (
    named(uses, "blender_create_model").length ||
    builds.some(
      ({ input }) => !absent(input.code) || !Array.isArray(input.edits) || input.edits.length > 0,
    )
  )
    problems.push("changed the geometry");
  const edits = named(uses, "edit_model").filter(({ input }) => !absent(input.acceptance));
  const last = edits.at(-1);
  const parsed = acceptanceSchema.safeParse(last?.input.acceptance);
  if (
    !last ||
    last.input.modelId !== uuid(1) ||
    last.step <= (first?.step ?? 0) ||
    !parsed.success ||
    !expected(cleanAcceptance(parsed.data))
  )
    problems.push("did not save the intended exception for the reported parts");
  if (
    edits.some(
      ({ input }) => (input.acceptance as { separateParts?: string[] }).separateParts?.length,
    )
  )
    problems.push("allowed a part to float");
  return problems;
}
