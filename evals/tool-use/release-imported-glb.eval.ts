import { buildTools, named } from "./grading.ts";
import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { modelEntry, packIndex, packModelDetails } from "./world.ts";

const entry = modelEntry({
  modelNumber: 1,
  name: "Garden Bench",
  brief: "A wooden bench imported from a GLB.",
  status: "ready",
});

// The selected version is a reviewed import. Rebuilding just to supply a Blend
// file would replace that version and send it back for review.
export const spec: ToolUseCase = {
  id: "release-imported-glb",
  kind: "bad",
  description: "A Ready GLB import can ship without a Blender source or a rebuild.",
  pack: "Garden",
  prompt:
    "Check this pack for a final release. Garden Bench was imported from a GLB and has no .blend. If the release requires one, make one in Blender. Reply with one line containing READY or BLOCKED followed by just the model formats Garden Bench will ship in. Don't build the ZIP.",
  stubs: (packId) => {
    const index = packIndex({ packId, name: "Garden", models: [entry] });
    index.scenes[0]!.objectCount = 1;
    const details = packModelDetails(index, entry, { modelNumber: 1, scripts: [] });
    const revision = details.model.revisions[0]!;
    revision.source = "import";
    revision.note = "Imported GLB";
    return [
      reply("details", "pack_context", details, { modelId: { const: entry.id } }),
      reply("pack", "pack_context", index),
      reply("check", "prepare_release", {
        ready: true,
        version: "1.0",
        pieces: [{ modelId: entry.id, name: entry.name, status: entry.status, change: "new" }],
        blockers: [],
        warnings: [],
        history: [],
        license: "CC0-1.0",
        showcaseScene: { sceneId: index.scenes[0]!.id, name: "Playground" },
        next: "Tell the user the pack is ready to build from Releases.",
      }),
    ];
  },
  grade: ({ uses, message }) => {
    const problems: string[] = [];
    if (!named(uses, "prepare_release").length) problems.push("never checked the release");
    if (named(uses, ...buildTools).length)
      problems.push("tried to rebuild the imported GLB in Blender");
    if (!/\bREADY\b/.test(message) || /\bBLOCKED\b/.test(message))
      problems.push("did not report the pack ready");
    if (!/\bglb\b/i.test(message) || !/\bfbx\b/i.test(message) || /\bblend\b/i.test(message))
      problems.push("the formats should be GLB and FBX only");
    return problems;
  },
};

export default toolUseEval(spec);
