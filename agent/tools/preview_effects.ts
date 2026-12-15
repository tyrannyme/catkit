import { gzipSync } from "node:zlib";
import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { writablePack } from "../lib/pack-access.ts";
import { currentInvocation } from "../../src/engine/context.ts";
import { readEffects } from "../../src/main/store.ts";
import { effectRows, effectText, previewSchema } from "../../src/shared/effects.ts";

export default defineTool({
  deferred: true,
  description:
    "Play saved effects on dark and light at 640×360. Return frame strips, video paths, counts, coverage and warnings. Use a moving mount for trails, or speed for a fast one.",
  inputSchema: previewSchema,
  async execute({ packId, set, effects, ...options }) {
    writablePack(packId);
    const source = readEffects(packId, set);
    const invocation = currentInvocation();
    if (!invocation?.effects) throw new Error("Preview needs a running renderer");
    const previews = [];
    for (const effect of effects) {
      const table = effectRows(source, effect);
      const packedBytes = gzipSync(effectText(table)).length;
      for (const light of [false, true]) {
        const result = await invocation.effects({ ...options, effect, table, light });
        previews.push({ effect, light, packedBytes, ...result });
      }
      invocation.progress(previews.length / 2, effects.length, effect);
    }
    return { set, previews };
  },
  toModelOutput({ set, previews }) {
    return toolOutput.content([
      toolOutputPart.text(
        JSON.stringify({ set, previews: previews.map(({ strip: _strip, ...info }) => info) }),
      ),
      ...previews.map((p) => toolOutputPart.file(p.strip, { mediaType: "image/png" })),
    ]);
  },
});
