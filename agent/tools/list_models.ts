import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";
import { getPack } from "../../src/main/store.ts";
import { readablePack } from "../lib/pack-access.ts";

/** Past this many, the agent filters: 500 models are about 55K characters. */
const listLimit = 500;

export default defineTool({
  description:
    'List a pack\'s models, up to 500 at a time, as only their id, name, folder and status, sorted by folder and name: for finding the IDs of many models, such as before edit_models. Filter by folder (it and the folders below it; "" for the root alone), status or a name fragment; past 500, omitted counts the rest and a filter reaches them. pack_context gives briefs and details.',
  inputSchema: z.object({
    packId: z.string().uuid(),
    folder: z.string().max(240).nullish(),
    status: z.enum(["planned", "in-progress", "ready"]).nullish(),
    query: z.string().max(80).nullish().describe("Part of the name, any case."),
  }),
  execute({ packId, folder, status, query }) {
    readablePack(packId);
    const scope = folder?.replace(/^\/+|\/+$/g, "");
    const inScope = (path = "") =>
      scope === undefined || (scope ? path === scope || path.startsWith(`${scope}/`) : !path);
    const fragment = query?.toLowerCase();
    const models = getPack(packId)
      .models.filter(
        (model) =>
          inScope(model.folder) &&
          (!status || model.status === status) &&
          (!fragment || model.name.toLowerCase().includes(fragment)),
      )
      .map(({ id, name, folder, status }) => ({ id, name, ...(folder && { folder }), status }))
      .sort(
        (a, b) => (a.folder ?? "").localeCompare(b.folder ?? "") || a.name.localeCompare(b.name),
      );
    return {
      count: models.length,
      models: models.slice(0, listLimit),
      ...(models.length > listLimit && {
        omitted: models.length - listLimit,
        omittedNote: `Only the first ${listLimit}; filter by folder, status or query for the rest.`,
      }),
    };
  },
});
