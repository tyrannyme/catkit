import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import {
  getPack,
  maxPackModuleLength,
  readPackModules,
  removePackModule,
  savePackModule,
} from "../../src/main/store.ts";
import { moduleVersion, packModuleName } from "../../src/shared/pack.ts";
import { importerList, lineCount, moduleImporters, moduleSummary } from "../lib/pack-modules.ts";
import { applyScriptEdits, packModuleTarget, scriptEditSchema } from "../lib/script-edits.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  description:
    "Create, edit or remove a pack module: shared Blender Python that model scripts import by name, like a file in a codebase. Use one for any set, kit or family of variants (chess pieces in six colourways, a market's stalls, a modular wall kit): write the shared construction once as functions taking per-model parameters such as palette colors, sizes and variant options, then keep each model's script a few lines, e.g. `from chess_pieces import build_piece` then `build_piece('knight', color='Ivory')`. Modules see the same globals as model scripts (bpy, catkit_scene and the catkit_* helpers) and may import each other. Send code to create a module or rewrite most of it; otherwise send edits, exact replacements like blender_refine_model's, quoting the module from pack_context module. Saving rebuilds no model: the result lists the models whose selected revision imports it; rerun each outdated one with blender_refine_model edits: [], or edits to its own script. A model marked appended was built with a version this one only adds new top-level code after; check whether it needs rerunning.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    name: z
      .string()
      .regex(packModuleName)
      .describe("Module name as imported, e.g. chess_pieces for `import chess_pieces`."),
    code: z
      .string()
      .min(1)
      .max(maxPackModuleLength)
      .nullish()
      .describe(
        "The module's whole source; start it with a one-line docstring saying what it builds. Null when sending edits or remove.",
      ),
    edits: z
      .array(scriptEditSchema)
      .min(1)
      .max(40)
      .nullish()
      .describe(
        "Replacements applied in order to the module's current source, each to the result of the ones before. Null when sending code or remove.",
      ),
    expectedVersion: z
      .string()
      .nullish()
      .describe(
        "The version you read. If the module changed since, the call fails instead of overwriting it.",
      ),
    remove: z
      .boolean()
      .nullish()
      .describe(
        "True to remove the module from the pack. Revisions built with it keep their copy.",
      ),
  }),
  execute({ packId, name, code, edits, remove, expectedVersion }) {
    writablePack(packId);
    if ([code, edits, remove || null].filter((value) => value != null).length !== 1)
      throw new Error("Send exactly one of code, edits or remove: true.");
    const exists = getPack(packId).modules?.some((item) => item.name === name);
    if (remove) {
      const importers = moduleImporters(getPack(packId), name);
      removePackModule(packId, name);
      return {
        name,
        removed: true,
        ...(importers.length
          ? {
              ...importerList(importers, 20),
              next: "These models' scripts still import it, so they fail on their next rerun until edited.",
            }
          : {}),
      };
    }
    if (edits && !exists)
      throw new Error(`Module ${name} does not exist yet. Send code to create it.`);
    const current = edits && readPackModules(packId)[name]!;
    const source = edits ? applyScriptEdits(current!.code, edits, packModuleTarget(name)) : code!;
    const saved = savePackModule(
      packId,
      name,
      source,
      expectedVersion ?? (current ? moduleVersion(current.path) : undefined),
    );
    const importers = moduleImporters(getPack(packId), name);
    const outdated = importers.some((item) => item.outdated);
    const appended = importers.some((item) => item.appended);
    return {
      name,
      version: moduleVersion(saved.path),
      created: !exists,
      summary: moduleSummary(source),
      lines: lineCount(source),
      ...importerList(importers, 20),
      ...(importers.length > 20 && {
        allImporters: `pack_context with module: "${name}" lists all ${importers.length}.`,
      }),
      ...(importers.length
        ? {
            next: [
              "No model was rebuilt.",
              outdated &&
                "Rerun each outdated model with blender_refine_model edits: [] (or edits to its own script) and review its preview.",
              appended &&
                "Models marked appended were built with a version this one only adds new top-level code after: their scripts call the same code unless the added code changes state on import (a registry or setting their functions read). Check whether each needs rerunning.",
            ]
              .filter(Boolean)
              .join(" "),
          }
        : {}),
    };
  },
});
