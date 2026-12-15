import fs from "node:fs";
import path from "node:path";
import { toolOutput, toolOutputPart } from "eve/tools";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Read one curated low-poly field study with real measured geometry and a vision contact sheet. Kenney CC0 studies — cart: textured construction; chair: negative space/plain material; tree: profile economy; palette: actual Kenney color map and CatKit's reusable Blender palette/profile helper API. CatKit props with their authored job code — barrel: one profiled shell with palette bands; handcart: an assembly of plain parts with real gaps, and a one-line source edit. These references teach craft and are not project assets.",
  inputSchema: z.object({
    topic: z.enum(["cart", "chair", "tree", "palette", "barrel", "handcart"]),
  }),
  execute({ topic }) {
    const root = path.resolve(process.env.CATKIT_APP_ROOT ?? process.cwd(), "fixtures/studies");
    return {
      topic,
      guide: fs.readFileSync(path.join(root, `${topic}.md`), "utf8"),
      base64: fs.readFileSync(path.join(root, `${topic}-sheet.png`)).toString("base64"),
    };
  },
  toModelOutput({ base64, ...study }) {
    return toolOutput.content([
      toolOutputPart.text(JSON.stringify(study)),
      toolOutputPart.file(base64, { mediaType: "image/png" }),
    ]);
  },
});
