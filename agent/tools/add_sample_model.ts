import path from "node:path";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { addFixture, getPack } from "../../src/main/store.ts";
import { sampleFixtures } from "../../src/shared/pack.ts";
import { writablePack } from "../lib/pack-access.ts";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Add one free Kenney Fantasy Town CC0 sample GLB to the pack for layout experiments. These are fixtures, not generated models. Available files: tree.glb, cart.glb, lantern.glb, rock-large.glb.",
  inputSchema: z.object({
    packId: z.string().uuid(),
    file: z.enum(["tree.glb", "cart.glb", "lantern.glb", "rock-large.glb"]),
  }),
  execute({ packId, file }) {
    writablePack(packId);
    const fixture = sampleFixtures.find((item) => item.file === file)!;
    addFixture(
      packId,
      file,
      path.resolve(process.env.CATKIT_APP_ROOT ?? process.cwd(), "fixtures"),
    );
    const pack = getPack(packId);
    return pack.models.findLast((model) => model.name === fixture.name);
  },
});
