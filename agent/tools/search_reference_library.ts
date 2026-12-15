import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { defineTool } from "../lib/define-tool.ts";
import { z } from "zod";

type Pack = {
  id: string;
  title: string;
  creator: string;
  description: string;
  catalog: string;
  source_url: string | null;
};
type Asset = {
  id: string;
  title: string;
  description: string;
  tags: string[];
  models: string[];
  metadata: Record<string, unknown>;
};

export default defineTool({
  // Rarely used (at most 0.2% of calls in the build of a 362-model pack), so it stays out of
  // every call's tool list; the agent finds it with eve__search. See AGENTS.md.
  deferred: true,
  description:
    "Search the shared CC0 stylized 3D reference library by subject, creator, or pack. Returns original model paths for Blender inspection, descriptions, measured metadata where available, and license provenance. Empty query lists packs; use a collectionId to browse its models. These are third-party references, not generated project assets. Inspect geometry and materials before drawing construction conclusions.",
  inputSchema: z.object({
    query: z.string().default(""),
    collectionId: z.string().optional(),
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(30).default(15),
  }),
  execute({ query = "", collectionId, offset = 0, limit = 15 }) {
    const manifestPath = path.resolve(
      process.env.CATKIT_APP_ROOT ?? process.cwd(),
      "fixtures/reference-library.lock.json",
    );
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { sha256: string };
    const home =
      process.env.CATKIT_REFERENCE_HOME ??
      path.join(
        process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share"),
        "catkit/reference-library",
      );
    const root = path.join(home, manifest.sha256);
    if (!fs.existsSync(path.join(root, "catalog.json"))) {
      return {
        error: "Reference library is not installed. From a repository checkout, run: pnpm assets",
        expectedPath: root,
        sharedAcrossWorktrees: true,
      };
    }
    const { packs } = JSON.parse(fs.readFileSync(path.join(root, "catalog.json"), "utf8")) as {
      packs: Pack[];
    };
    if (!query.trim() && !collectionId) {
      return { total: packs.length, packs: packs.slice(offset, offset + limit) };
    }
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const results = packs
      .filter((pack) => !collectionId || pack.id === collectionId)
      .flatMap((pack) => {
        const catalogPath = path.join(root, pack.catalog);
        const { assets } = JSON.parse(fs.readFileSync(catalogPath, "utf8")) as {
          assets: Asset[];
        };
        return assets
          .filter((asset) => {
            const text = [pack.title, pack.creator, asset.title, asset.description, ...asset.tags]
              .join(" ")
              .toLowerCase();
            return words.every((word) => text.includes(word));
          })
          .map((asset) => ({
            ...asset,
            models: asset.models.map((model) => path.join(path.dirname(catalogPath), model)),
            pack: pack.title,
            collectionId: pack.id,
            creator: pack.creator,
            license: "CC0-1.0",
            provenance: catalogPath,
            sourceUrl: pack.source_url,
          }));
      });
    return { total: results.length, results: results.slice(offset, offset + limit) };
  },
});
