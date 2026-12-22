import { starterMount } from "../shared/starter-effects.ts";
import path from "node:path";
import { effectEditSchema, effectSetSchema, effectText } from "../shared/effects.ts";
import { glbSpots } from "../shared/glb-spots.ts";
import crypto from "node:crypto";
import fs from "node:fs";
import type { Pack } from "../shared/pack.ts";
import { tileGrid } from "../shared/glb-edges.ts";
import { releaseGlb } from "./glb-compact.ts";
import { orderTextureSets } from "./glb-texture-sets.ts";
import { licenseTexts } from "./license-texts.ts";
import { knownLicense, knownLicenses } from "../shared/licenses.ts";
import { glbClips, glbExpressions } from "../shared/glb-clips.ts";
import { inspectGlbComplexity, type GlbDocument } from "../shared/glb-complexity.ts";
import { parseGlb } from "../shared/glb.ts";
import { hasHumanoidSkeleton } from "../shared/humanoid.ts";
import { inspectGlbTextures } from "../shared/glb-textures.ts";
import { releaseSlug, type ModelProvenance } from "../shared/project-exports.ts";
import {
  STORE_FILE_LABELS,
  buildVersion,
  storePackReadme,
  type StoreFileKind,
  type StorePiece,
  type StoreScene,
} from "../shared/store-pack.ts";
import { CatkitError } from "../shared/errors.ts";
import { progressOf, projectFile, type ArchiveRun } from "./project-archives.ts";
import { digestOf, writeZip, type Contents, type Digest } from "./zip.ts";

/**
 * One file of a release. The manifest needs every file's size and hash before any is packed,
 * so contents are read, or made from a model, once for each and never held in between.
 */
export interface StoreFile extends Digest {
  open(): Contents;
}
export type StoreFiles = Record<string, StoreFile>;

const storeFile = (open: () => Contents): StoreFile => ({ ...digestOf(open()), open });
const inMemory = (contents: Uint8Array | string) => {
  const bytes = typeof contents === "string" ? Buffer.from(contents) : contents;
  return storeFile(() => bytes);
};

type ManifestFile = {
  path: string;
  bytes: number;
  sha256: string;
  kind:
    | StoreFileKind
    | "godot-ignore"
    | "effect-table"
    | "effect-player"
    | "effect-scene"
    | "atlas"
    | "scene"
    | "scene-picture"
    | "scene-settings"
    | "hdri"
    | "license"
    | "readme";
  /** The piece version a file was copied or converted from. */
  modelId?: string;
  revisionId?: string;
  sourcePath?: string;
  /** For the atlas: the GLBs it was taken from. */
  extractedFrom?: string[];
  /** For the HDRI: where it came from. */
  provenance?: ModelProvenance;
};

/** The showcase scene as the renderer made it: one GLB, and a PNG from its saved camera. */
export interface Showcase {
  glb: Uint8Array;
  picture: Uint8Array;
}

/** Byte order, so the file order doesn't depend on the machine's locale. */
const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const digest = ({ bytes, sha256 }: Digest): Digest => ({ bytes, sha256 });
const sha = (bytes: Uint8Array) => crypto.createHash("sha256").update(bytes).digest("hex");

/** A licence CatKit knows by name in full, with the pack it covers; any other text as it is. */
export function licenseFile(packName: string, text: string): string {
  const known = knownLicense(text);
  if (!known) return `${text.trim()}\n`;
  const { name, url } = knownLicenses[known];
  return `${packName} is licensed under ${name} (${known}).
${url}

${licenseTexts[known]}
`;
}

/**
 * Reads each piece's files and takes the palette atlas out of the GLBs, so the
 * texture in the ZIP is the one the models actually use. Pieces in flat
 * material colours have no atlas, and the ZIP then has no Textures folder.
 * Nothing here depends on the clock, so the same pieces always give the same
 * files and manifest.
 * Animated pieces get their GLB's clips, for the manifest and README.
 * The showcase scene is assembled and drawn by the renderer, and passed in.
 */
export function storePackFiles(
  pack: Pack,
  directory: string,
  pieces: StorePiece[],
  shown: { scene: StoreScene; showcase: Showcase } | undefined,
  version = "1.0",
  {
    wip,
    leftOut,
  }: {
    /** A work-in-progress build: the problems it was built despite. */
    wip?: readonly string[] | undefined;
    /** A draft of some models, without the scene and the effects: the names of the others. */
    leftOut?: readonly string[] | undefined;
  } = {},
): StoreFiles {
  const files: StoreFiles = {};
  const manifest: ManifestFile[] = [];
  const errors: string[] = [];
  const atlases = new Map<
    string,
    { name: string; mimeType: string; file: StoreFile; from: string[] }
  >();
  let embedded = false;
  for (const piece of pieces)
    for (const file of piece.files) {
      let source: string;
      try {
        source = projectFile(directory, file.sourcePath);
      } catch {
        errors.push(`${piece.name} has no ${STORE_FILE_LABELS[file.kind]}.`);
        continue;
      }
      const model = pack.models.find((item) => item.id === piece.modelId);
      const setting = model?.collision;
      const tile = !!model?.acceptance?.edges;
      const shipped = () =>
        releaseGlb(
          fs.readFileSync(source),
          releaseSlug(piece.name),
          setting,
          tile,
          pack.keepPartNames,
        );
      let bytes: Uint8Array = new Uint8Array();
      if (file.kind === "glb")
        try {
          const made = shipped();
          bytes = made.bytes;
          if (made.collision) piece.collision = made.collision;
        } catch (cause) {
          errors.push(`${piece.name}: ${cause instanceof Error ? cause.message : String(cause)}`);
          continue;
        }
      const stored: StoreFile =
        file.kind === "glb"
          ? { ...digestOf(bytes), open: () => shipped().bytes }
          : storeFile(() => source);
      files[file.path] = stored;
      manifest.push({
        path: file.path,
        ...digest(stored),
        kind: file.kind,
        modelId: piece.modelId,
        revisionId: piece.revisionId,
        sourcePath: file.sourcePath,
      });
      if (file.kind !== "glb") continue;
      try {
        const { triangles, uniqueMaterials } = inspectGlbComplexity(bytes);
        piece.triangles = triangles;
        piece.materials = uniqueMaterials;
        const { spots } = glbSpots(bytes);
        if (spots.length) piece.spots = spots;
        if (model?.acceptance?.edges) {
          const grid = tileGrid(bytes, model.acceptance);
          if (typeof grid === "string") piece.tileOmission = grid;
          else piece.tile = grid;
        }
        const clips = glbClips(bytes);
        if (clips.length) piece.clips = clips;
        const expressions = glbExpressions(bytes);
        if (expressions.length) piece.expressions = expressions;
        const document = parseGlb(bytes).document as GlbDocument;
        const rootName = document.scenes?.[document.scene ?? 0]?.name;
        if (pack.keepPartNames && rootName) piece.rootName = rootName;
        piece.parts = (document.nodes ?? []).flatMap(({ mesh, name }) =>
          mesh !== undefined && name ? [name] : [],
        );
        if (hasHumanoidSkeleton(document)) piece.skeleton = "humanoid";
        if (
          document.meshes?.some(({ primitives }) =>
            primitives?.some(({ attributes }) => attributes?.COLOR_0 !== undefined),
          )
        )
          piece.vertexColors = true;
        embedded ||= !!document.images?.length;
        for (const texture of inspectGlbTextures(bytes).textures) {
          if (!texture.usages.includes("Color")) continue;
          const key = sha(texture.bytes);
          const atlas = atlases.get(key);
          if (atlas) atlas.from.push(file.path);
          else {
            const { name, mimeType } = texture;
            // Read from the model again when it is packed: some packs have an atlas per piece.
            const open = () =>
              inspectGlbTextures(shipped().bytes).textures.find((item) => sha(item.bytes) === key)!
                .bytes;
            const atlasFile = { bytes: texture.bytes.length, sha256: key, open };
            atlases.set(key, { name, mimeType, file: atlasFile, from: [file.path] });
          }
        }
      } catch (cause) {
        errors.push(`${piece.name}: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
  if (errors.length) throw new Error(errors.join("\n"));

  for (const atlas of atlases.values()) {
    const extension = atlas.mimeType === "image/jpeg" ? "jpg" : atlas.mimeType.slice(6);
    const base = `Textures/${releaseSlug(atlas.name)}`;
    let path = `${base}.${extension}`;
    for (let copy = 2; files[path]; copy++) path = `${base}-${copy}.${extension}`;
    files[path] = atlas.file;
    manifest.push({
      path,
      ...digest(atlas.file),
      kind: "atlas",
      extractedFrom: atlas.from,
    });
  }
  // Keep Godot from launching Blender when importing the whole ZIP.
  if (manifest.some((file) => file.kind === "blend")) {
    const path = "Blend/.gdignore";
    files[path] = inMemory(new Uint8Array());
    manifest.push({ path, ...digest(files[path]), kind: "godot-ignore" });
  }
  const scene = shown?.scene;
  for (const [path, kind, contents] of shown
    ? ([
        [shown.scene.glbPath, "scene", orderTextureSets(shown.showcase.glb)],
        [shown.scene.picturePath, "scene-picture", shown.showcase.picture],
        [
          shown.scene.settingsPath,
          "scene-settings",
          `${JSON.stringify(shown.scene.settings, null, 2)}\n`,
        ],
      ] as const)
    : []) {
    files[path] = inMemory(contents);
    manifest.push({ path, ...digest(files[path]), kind });
  }
  const hdri = scene?.settings.hdri;
  if (hdri && scene?.hdriSourcePath) {
    let source: string;
    try {
      source = projectFile(directory, scene.hdriSourcePath);
    } catch {
      throw new Error(`The showcase scene's HDRI is missing: ${scene.hdriSourcePath}.`);
    }
    files[hdri.file] = storeFile(() => source);
    manifest.push({
      path: hdri.file,
      ...digest(files[hdri.file]!),
      kind: "hdri",
      sourcePath: scene.hdriSourcePath,
      ...(hdri.provenance ? { provenance: hdri.provenance } : {}),
    });
  }

  const effectSets = [];
  const mounts: string[] = [];
  function addReleaseFile(file: string, kind: ManifestFile["kind"], contents: Uint8Array | string) {
    const stored = inMemory(contents);
    files[file] = stored;
    manifest.push({ path: file, ...digest(stored), kind });
  }
  for (const entry of leftOut ? [] : (pack.effectSets ?? [])) {
    const { set, restore } = effectEditSchema.parse({ set: entry.name, restore: entry.version });
    const bytes = fs.readFileSync(
      projectFile(directory, `effects/versions/${set}/${restore}.fx.json`),
    );
    if (sha(bytes).slice(0, 16) !== restore) throw new Error("Effect version changed: " + set);
    const table = effectSetSchema.parse(JSON.parse(bytes.toString("utf8")));
    const names = Object.keys(table.effects);
    if (!names.length) continue;
    const file = `effects/${set}.fx.json`;
    addReleaseFile(file, "effect-table", effectText(table));
    const scenes = names.map((name) => {
      const mount = starterMount(table, name);
      if (mount) mounts.push(`${set}/${name}  ${mount}`);
      const scene = `effects/${set}/${name}.tscn`;
      addReleaseFile(
        scene,
        "effect-scene",
        `[gd_scene format=3]

[ext_resource type="Script" path="../godot_effects.gd" id="1"]
[ext_resource type="JSON" path="../${set}.fx.json" id="2"]

[node name="${name}" type="Node3D"]
script = ExtResource("1")
table = ExtResource("2")
effect = "${name}"
`,
      );
      return { name, scene };
    });
    effectSets.push({ set, version: restore, file, effects: scenes });
  }
  if (effectSets.length)
    addReleaseFile(
      "effects/godot_effects.gd",
      "effect-player",
      fs.readFileSync(
        path.join(process.env.CATKIT_APP_ROOT ?? process.cwd(), "scripts", "godot_effects.gd"),
      ),
    );
  files["LICENSE.txt"] = inMemory(licenseFile(pack.name, pack.license!));
  files["README.txt"] = inMemory(
    storePackReadme(
      pack,
      pieces,
      atlases.size ? "atlases" : embedded ? "embedded" : "none",
      hdri ? (hdri.provenance ?? true) : undefined,
      wip,
      scene?.omittedModels,
      leftOut,
    ) + (mounts.length ? `\nEffect mounts at size 1000\n\n${mounts.join("\n")}\n` : ""),
  );
  for (const [path, kind] of [
    ["LICENSE.txt", "license"],
    ["README.txt", "readme"],
  ] as const)
    manifest.push({ path, ...digest(files[path]!), kind });

  files["manifest.json"] = inMemory(
    `${JSON.stringify(
      {
        format: "catkit-store-pack",
        version: 1,
        pack: pack.name,
        ...(pack.releaseFbx === false && { hasFbx: false }),
        release: buildVersion(version, { wip: Boolean(wip), only: leftOut }),
        ...(wip ? { wip: true, problems: wip } : {}),
        ...(leftOut && {
          partial: { models: pieces.length, of: pieces.length + leftOut.length, leftOut },
        }),
        ...(effectSets.length && { effectSets, effectPlayer: "effects/godot_effects.gd" }),
        pieces: pieces.map(({ files: pieceFiles, ...piece }) => ({
          ...piece,
          hasBlend: pieceFiles.some((file) => file.kind === "blend"),
          files: pieceFiles.map((file) => file.path),
        })),
        ...(scene && {
          scene: {
            name: scene.name,
            glb: scene.glbPath,
            picture: scene.picturePath,
            settings: scene.settingsPath,
            ...(scene.omittedModels.length ? { omittedModels: scene.omittedModels } : {}),
          },
        }),
        files: manifest.sort((a, b) => byPath(a.path, b.path)),
      },
      null,
      2,
    )}\n`,
  );
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => byPath(a, b)));
}

/** Entries are dated by the newest piece version, not the build, so rebuilding changes nothing. */
export async function writeStorePack(
  files: StoreFiles,
  pieces: StorePiece[],
  destination: string,
  run: ArchiveRun = {},
): Promise<void> {
  const newest = pieces
    .map((piece) => piece.revisionCreatedAt)
    .sort()
    .at(-1);
  const entries = Object.entries(files);
  const report = progressOf(run, entries.length);
  await writeZip(
    destination,
    async (zip) => {
      for (const [name, file] of entries) {
        const { sha256 } = await zip.add(name, file.open());
        if (sha256 !== file.sha256)
          throw new CatkitError(
            "conflict",
            `${name} changed while the release was being built, so nothing was written.`,
            "Build it again.",
          );
        report();
      }
    },
    {
      date: new Date(newest ?? "1980-01-01T00:00:00Z"),
      signal: run.signal,
      overwrite: run.overwrite,
      reproducible: true,
    },
  );
}
