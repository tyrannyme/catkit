import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { requireWholeGlb } from "../../src/main/glb-check.ts";
import type { ProjectPalette } from "../../src/shared/project-palette.ts";
import { callBlender } from "./blender.ts";
import { orderTextureSets } from "../../src/main/glb-texture-sets.ts";
import type { PolyHavenUse } from "../../src/shared/polyhaven.ts";
import { polyHavenRoot } from "./polyhaven.ts";
import { temporaryFolder } from "../../src/main/temporary.ts";

/**
 * The pack modules a job can import: those its code names, and those they name in
 * turn. Any word matching a module name counts, so a comment can add one but no
 * import is missed; jobs stay small however many modules a pack keeps.
 */
export function modulesNamedBy(
  code: string,
  modules: Record<string, string>,
): Record<string, string> {
  const needed: Record<string, string> = {};
  const pending = [code];
  while (pending.length)
    for (const word of new Set(pending.pop()!.match(/[A-Za-z_][A-Za-z0-9_]*/g)))
      if (Object.hasOwn(modules, word) && !Object.hasOwn(needed, word)) {
        needed[word] = modules[word]!;
        pending.push(modules[word]!);
      }
  return needed;
}

export interface BlenderGeometryReport {
  coordinateSystem: string;
  meshCount: number;
  vertices: number;
  triangles: number;
  bounds: { min: number[]; max: number[]; size: number[] };
  objects: Array<{
    name: string;
    vertices: number;
    triangles: number;
    polygons: number;
    uvLayers: string[];
    materials: string[];
    scale: number[];
    negativeScale: boolean;
  }>;
  materials: Array<{ name: string; usesNodes: boolean; nodeTypes: string[]; images: string[] }>;
  warnings: string[];
  /** Animation clips, each one armature action moving rigid parts. */
  clips?: Array<{
    name: string;
    loop: boolean;
    seconds: number;
    parts: string[];
    /** The expressions the clip keys. */
    expressions?: string[];
  }>;
  /** Shape keys: the meshes each moves, how many vertices, and how far in meters. */
  expressions?: Array<{ name: string; meshes: string[]; vertices: number; reach: number }>;
  /** Clips on armatures the model brought, such as an imported Mixamo rig; loop is null when unmarked. */
  rigClips?: Array<{ name: string; loop: boolean | null; seconds: number; rig: string }>;
  /** What the asset code printed, last 4,000 characters. */
  printed?: string;
  /** Pack modules the asset code imported, directly or through another module. */
  modules?: string[];
  /** Poly Haven textures the materials were built from. */
  polyhaven?: PolyHavenUse[];
  /** The model has catkit_voxels meshes, saved beside the GLB as a .vox file. */
  voxels?: boolean;
}

/** A close-up catkit_paint_surface asked for: a painted place and a camera that sees it. */
export interface BlenderPaintView {
  label: string;
  location: [number, number, number];
  camera: [number, number, number];
  /** Share of the painted place's sample points the camera sees. */
  visible?: number;
}

interface BlenderJobConfig {
  work: string;
  /** CatKit's Poly Haven download folder, read by catkit_polyhaven_material. */
  polyhavenRoot?: string;
  extraMeshRoot?: string;
  input?: string;
  inspectAt?: number;
  sourceInput?: string;
  /** A MagicaVoxel file the asset code reads as catkit_source_vox. */
  voxInput?: string;
  output?: string;
  /** Where the job writes its voxel meshes as one .vox file, if it has any. */
  vox?: string;
  report: string;
  code: string;
  references?: Record<string, string>;
  palette?: ProjectPalette;
  source?: string;
  /** Pack script modules by name, importable by the asset code. */
  modules?: Record<string, string>;
}

/**
 * Helper modules in the order a job loads them, before the runner. They share
 * one Python namespace, so their top-level names must not collide.
 */
export const blenderJobScripts = [
  "blender_palette.py",
  "blender_generators.py",
  "blender_construction.py",
  "blender_clips.py",
  "blender_surfaces.py",
  "blender_polyhaven.py",
  "blender_paint.py",
  "blender_shapes.py",
  "blender_cards.py",
  "blender_voxels.py",
  "blender_psx.py",
  "blender_views.py",
  "blender_outside.py",
  "blender_job.py",
];

export function buildBlenderJobScript(config: BlenderJobConfig): string {
  const root = process.env.CATKIT_APP_ROOT ?? process.cwd();
  // Each helper is compiled under its own path with its text in linecache, so
  // inspect.getsource(catkit_paint_surface), help() and tracebacks can read it; run
  // as one exec'd string, every helper was "<string>" with no source.
  const helpers = blenderJobScripts.map((name) => {
    const file = path.resolve(root, "scripts", name);
    return [file, fs.readFileSync(file, "utf8")];
  });
  // A JSON string decoded by Python avoids JS/Python literal differences and quoting injection.
  return `import linecache as _catkit_linecache
for _catkit_file, _catkit_source in ${JSON.stringify(helpers)}:
    _catkit_linecache.cache[_catkit_file] = (len(_catkit_source), None, _catkit_source.splitlines(True), _catkit_file)
    exec(compile(_catkit_source, _catkit_file, "exec"), globals())
run_catkit_job(json.loads(${JSON.stringify(JSON.stringify(config))}))
`;
}

export async function runBlenderJob(options: {
  input?: Buffer;
  /** Inspect the active imported clip at this time in seconds, keeping the rig intact. */
  inspectAt?: number | undefined;
  sourceBlend?: Buffer;
  /** The scene's MagicaVoxel source, exposed to the code as catkit_source_vox. */
  sourceVox?: Buffer;
  code: string;
  userPrompt: string;
  /** What the job does in a few words, for conversations waiting behind it: "Golem build". */
  subject?: string;
  palette?: ProjectPalette;
  /** Pack script modules by name; the report lists the ones the code imported. */
  modules?: Record<string, string>;
  exportModel?: boolean;
  artifacts?: string[];
  /** Files the job may write; missing ones are left out of `artifacts`. */
  optionalArtifacts?: string[];
  references?: Record<string, { bytes: Buffer; extension: string }>;
  abortSignal?: AbortSignal;
}): Promise<{
  model?: Buffer;
  sourceBlend?: Buffer;
  /** The model's voxel meshes as MagicaVoxel, when it was built with catkit_voxels. */
  vox?: Buffer;
  /** The silhouette overlay the code saved with catkit_fit_check, if it called it. */
  fitCheck?: Buffer;
  /** Close-ups of the places catkit_paint_surface painted, for the preview to render. */
  paintViews?: BlenderPaintView[];
  report: BlenderGeometryReport;
  artifacts: Record<string, Buffer>;
  blenderResult: string;
}> {
  options.abortSignal?.throwIfAborted();
  if (options.input && options.sourceBlend)
    throw new Error("A Blender job accepts either a GLB or a Blender source, not both.");
  if (options.sourceBlend && options.sourceBlend.toString("ascii", 0, 7) !== "BLENDER")
    throw new Error("The selected revision has an invalid Blender source file.");
  if (options.sourceVox && options.sourceVox.toString("ascii", 0, 4) !== "VOX ")
    throw new Error("The selected revision has an invalid MagicaVoxel file.");
  if (options.input) requireWholeGlb(options.input, "The selected revision's GLB");
  for (const reference of Object.values(options.references ?? {})) {
    if (![".png", ".jpg", ".webp"].includes(reference.extension))
      throw new Error("Unsupported reference image format.");
  }
  for (const artifact of [...(options.artifacts ?? []), ...(options.optionalArtifacts ?? [])]) {
    if (path.basename(artifact) !== artifact || artifact === "." || artifact === "..") {
      throw new Error("Blender artifact names must be plain filenames.");
    }
  }
  const work = temporaryFolder("blender");
  const config: BlenderJobConfig = {
    work,
    extraMeshRoot: path.join(
      process.env.CATKIT_BLENDER_ADDONS_DIR ??
        path.join(
          process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"),
          "CatKit",
          "blender-addons",
        ),
      "extra_mesh_objects-0.4.1",
    ),
    polyhavenRoot: polyHavenRoot(),
    code: options.code,
    ...(options.palette ? { palette: options.palette } : {}),
    ...(options.modules ? { modules: modulesNamedBy(options.code, options.modules) } : {}),
    report: path.join(work, "report.json"),
    ...(options.inspectAt !== undefined && { inspectAt: options.inspectAt }),
    ...(options.input ? { input: path.join(work, "input.glb") } : {}),
    ...(options.sourceBlend ? { sourceInput: path.join(work, "input.blend") } : {}),
    ...(options.sourceVox ? { voxInput: path.join(work, "input.vox") } : {}),
    ...(options.exportModel !== false
      ? {
          output: path.join(work, "output.glb"),
          source: path.join(work, "source.blend"),
          vox: path.join(work, "model.vox"),
        }
      : {}),
  };
  try {
    config.references = {};
    for (const [index, [id, reference]] of Object.entries(options.references ?? {}).entries()) {
      const filename = path.join(work, `reference-${index}${reference.extension}`);
      fs.writeFileSync(filename, reference.bytes);
      config.references[id] = filename;
    }
    if (options.input && config.input) fs.writeFileSync(config.input, options.input);
    if (options.sourceBlend && config.sourceInput)
      fs.writeFileSync(config.sourceInput, options.sourceBlend);
    if (options.sourceVox && config.voxInput) fs.writeFileSync(config.voxInput, options.sourceVox);
    const blenderResult = await callBlender(buildBlenderJobScript(config), {
      abortSignal: options.abortSignal,
      subject: options.subject,
    });
    if (!fs.existsSync(config.report)) {
      throw new Error(`Blender did not complete the asset job. ${blenderResult}`);
    }
    if (config.output && !fs.existsSync(config.output)) {
      throw new Error(`Blender did not export a GLB. ${blenderResult}`);
    }
    const artifacts: Record<string, Buffer> = {};
    for (const name of options.artifacts ?? []) {
      const filename = path.join(work, name);
      if (!fs.existsSync(filename)) throw new Error(`Blender did not produce ${name}.`);
      artifacts[name] = fs.readFileSync(filename);
    }
    for (const name of options.optionalArtifacts ?? []) {
      const filename = path.join(work, name);
      if (fs.existsSync(filename)) artifacts[name] = fs.readFileSync(filename);
    }
    return {
      ...(config.output
        ? { model: Buffer.from(orderTextureSets(fs.readFileSync(config.output))) }
        : {}),
      ...(config.source ? { sourceBlend: fs.readFileSync(config.source) } : {}),
      ...(config.vox && fs.existsSync(config.vox) ? { vox: fs.readFileSync(config.vox) } : {}),
      ...(fs.existsSync(path.join(work, "fit-check.png"))
        ? { fitCheck: fs.readFileSync(path.join(work, "fit-check.png")) }
        : {}),
      ...(fs.existsSync(path.join(work, "paint-views.json"))
        ? {
            paintViews: JSON.parse(
              fs.readFileSync(path.join(work, "paint-views.json"), "utf8"),
            ) as BlenderPaintView[],
          }
        : {}),
      report: JSON.parse(fs.readFileSync(config.report, "utf8")) as BlenderGeometryReport,
      artifacts,
      blenderResult,
    };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
