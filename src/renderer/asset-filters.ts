import type { PackModel } from "@shared/pack.ts";

/** A status chip in the Assets panel; Needs changes cuts across In progress. */
export type StatusFilter = "all" | PackModel["status"] | "needs-changes";

/** A model whose latest review asked for changes and that is not ready since. */
export function needsChanges(model: Pick<PackModel, "status" | "reviews">): boolean {
  return model.status !== "ready" && model.reviews?.at(-1)?.verdict === "revise";
}

export function matchesStatus(model: PackModel, status: StatusFilter): boolean {
  if (status === "all") return true;
  if (status === "needs-changes") return needsChanges(model);
  return model.status === status;
}

/** null for all models, "" for unfiled models, or a literal folder path. */
export type FolderFilter = string | null;

/** A folder holds its own models and those of every folder under it. */
export function inFolder(model: Pick<PackModel, "folder">, folder: FolderFilter): boolean {
  if (folder === null) return true;
  const own = model.folder ?? "";
  if (folder === "") return own === "";
  return own === folder || own.startsWith(`${folder}/`);
}

export type FolderNode = {
  /** The full path, as a model's `folder`. */
  path: string;
  name: string;
  /** Models here and in every folder below. */
  count: number;
  children: FolderNode[];
};

/**
 * The models' folders as a tree, sorted by name, each counting the models inside it
 * and below. Models outside any folder are counted at the root only.
 */
export function folderTree(models: Pick<PackModel, "folder">[]): FolderNode[] {
  const root: FolderNode = { path: "", name: "", count: 0, children: [] };
  for (const model of models) {
    const parts = (model.folder ?? "").split("/").filter(Boolean);
    let node = root;
    node.count += 1;
    parts.forEach((name, index) => {
      const path = parts.slice(0, index + 1).join("/");
      let child = node.children.find((item) => item.path === path);
      if (!child) {
        child = { path, name, count: 0, children: [] };
        node.children.push(child);
      }
      child.count += 1;
      node = child;
    });
  }
  const sort = (nodes: FolderNode[]) => {
    nodes.sort((a, b) => a.name.localeCompare(b.name));
    for (const node of nodes) sort(node.children);
    return nodes;
  };
  return sort(root.children);
}

/** The heading for a group of models inside the chosen folder: the rest of its path. */
export function groupLabel(folder: string, chosen: FolderFilter): string {
  if (chosen && folder.startsWith(chosen)) {
    const rest = folder.slice(chosen.length).replace(/^\//, "");
    return rest || chosen.split("/").at(-1)!;
  }
  return folder || "Unfiled";
}
