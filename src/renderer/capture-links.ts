import type { Pack } from "@shared/pack.ts";

export type ArtifactTextPart =
  | { type: "text"; text: string }
  | { type: "image"; label: string; path: string }
  | { type: "film"; label: string; path: string }
  | { type: "model"; label: string; modelId: string };

type PackFiles = {
  images: Set<string>;
  films: Map<string, string>;
  modelPaths: Map<string, string>;
};
// Each text part of a conversation asks, so a pack's files are listed once per pack.
const packFiles = new WeakMap<Pack, PackFiles>();

function filesOf(pack: Pack): PackFiles {
  let files = packFiles.get(pack);
  if (!files) {
    files = {
      images: new Set([
        ...pack.captures,
        ...(pack.annotations ?? []),
        ...(pack.chatImages ?? []),
        ...pack.references.map((reference) => reference.path),
        ...pack.models.flatMap((model) => model.references.map((reference) => reference.path)),
      ]),
      films: new Map((pack.films ?? []).map((film) => [film.path, film.name])),
      modelPaths: new Map(
        pack.models.flatMap((model) =>
          model.revisions.map((revision) => [revision.path, model.id] as const),
        ),
      ),
    };
    packFiles.set(pack, files);
  }
  return files;
}

/** Resolve only asset paths owned by this pack; prose cannot open arbitrary local files. */
export function splitArtifactLinks(text: string, pack: Pack): ArtifactTextPart[] {
  const { images, films, modelPaths } = filesOf(pack);
  const parts: ArtifactTextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(
    // A Markdown image of a pack file (`![label](path)`) becomes the same preview link as
    // `[label](path)`; leaving the `!` made it an <img> of the placeholder link.
    /!?\[([^\]\n]+)\]\(([^)\s]+)\)|`([^`\n]+)`|\b((?:annotations|captures|chat-images|films|models|references)\/[^\s`()[\],;]+?\.(?:png|jpe?g|webp|glb|webm|gif))/gi,
  )) {
    const [source, linkedLabel, linkedPath, codePath, rawPath] = match;
    const path = linkedPath ?? codePath ?? rawPath!;
    const image = images.has(path) && /\.(?:png|jpe?g|webp)$/i.test(path);
    const modelId = modelPaths.get(path);
    const film = films.get(path);
    if (!image && !modelId && film === undefined) continue;
    if (match.index > cursor) parts.push({ type: "text", text: text.slice(cursor, match.index) });
    if (film !== undefined) {
      parts.push({ type: "film", label: linkedLabel ?? film, path });
      cursor = match.index + source.length;
      continue;
    }
    const label =
      linkedLabel ??
      (modelId
        ? (pack.models.find((model) => model.id === modelId)?.name ?? "3D model")
        : pack.captures.includes(path)
          ? "View capture"
          : pack.annotations?.includes(path)
            ? "Annotated view"
            : pack.chatImages?.includes(path)
              ? "Pasted image"
              : ([...pack.references, ...pack.models.flatMap((model) => model.references)].find(
                  (reference) => reference.path === path,
                )?.name ?? "View image"));
    parts.push(
      image ? { type: "image", label, path } : { type: "model", label, modelId: modelId! },
    );
    cursor = match.index + source.length;
  }
  if (cursor < text.length) parts.push({ type: "text", text: text.slice(cursor) });
  return parts;
}
