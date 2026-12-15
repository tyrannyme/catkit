import { isPortablePathPart, unusableName } from "./portable-path.ts";

export type ModelRole = "deliverable" | "scene-support";
export type ModelProvenance = { author?: string; license?: string; sourceUrl?: string };

export function normalizeModelFolder(folder: string): string {
  const value = folder
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/g, "");
  if (!value) return "";
  const parts = value.split("/");
  for (const part of parts) {
    const problem = unusableName(part);
    if (problem)
      throw new Error(
        `A folder can't be called ${JSON.stringify(part)}: ${problem}. Choose another name, such as ${JSON.stringify(`${part.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "Models"} 2`)}.`,
      );
    if (!/^[\p{L}\p{N} _.-]{1,80}$/u.test(part))
      throw new Error(
        "Use folder names of up to 80 letters, digits, spaces, hyphens, dots and underscores.",
      );
  }
  if (value.length > 240) throw new Error("Model folder path is too long.");
  return parts.join("/");
}

/**
 * The file a model exports as, when its name has letters that file names leave out: 箱 becomes
 * model.glb. Undefined for a plain name, whose file says the same.
 */
export const standInFile = (name: string): string | undefined =>
  /[^ -~]/.test(name) ? `${releaseSlug(name)}.glb` : undefined;

/** The file name a model exports as, without its folder or extension. */
export function releaseSlug(name: string): string {
  const slug =
    name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 80) || "model";
  return isPortablePathPart(slug) ? slug : `${slug}-asset`;
}
