/**
 * The tool results the stubs return. They have the shapes the real tools return
 * (agent/tools/*.ts and the helpers they call); the numbers and names are made up.
 * A tool's `toModelOutput` still runs on them, so the model sees what it would see.
 */
import zlib from "node:zlib";
import type { previewSavedBlenderRevision } from "../../agent/lib/blender-preview.ts";
import type { ModelReview, ReviewBatch } from "../../agent/lib/ready-review.ts";

/** A fixed UUID, so stubs can match calls on the ids the model read from a result. */
export const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** The id of a model's `n`th revision. */
export const revisionId = (modelNumber: number, n = 1) => uuid(0x1000 * modelNumber + 0x100 + n);

const crcTable = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table.push(c >>> 0);
  }
  return table;
})();

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

/** A small flat-shaded picture of a box on a plain floor: a stand-in for the exported-GLB preview. */
export function previewImage(color: [number, number, number] = [150, 104, 62]): string {
  const width = 160;
  const height = 120;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const front = x >= 44 && x < 100 && y >= 42 && y < 96;
      const side = x >= 100 && x < 122 && y >= 34 && y < 88;
      const top = y >= 34 && y < 42 && x >= 44 && x < 122;
      const shade = front ? 1 : side ? 0.72 : top ? 1.12 : 0;
      const pixel = shade
        ? color.map((channel) => Math.min(255, Math.round(channel * shade)))
        : y > 88
          ? [205, 200, 190]
          : [232, 228, 218];
      row.set(pixel, 1 + x * 3);
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

/** What `blender_create_model` and `blender_refine_model` return after saving a revision. */
type Inspection = Awaited<ReturnType<typeof previewSavedBlenderRevision>>;

type BuildFacts = {
  triangles: number;
  /** Width, depth, height in glTF Y-up meters. */
  dimensions: [number, number, number];
  materials?: number;
  /** Errors the automatic checks found; the result then asks for a repair. */
  errors?: string[];
  printed?: string;
};

export function inspection(facts: BuildFacts): Inspection {
  const [x, y, z] = facts.dimensions;
  const materials = facts.materials ?? 1;
  const failed = !!facts.errors?.length;
  return {
    geometry: {
      coordinateSystem: "Blender Z-up; dimensions are X/Y/Z meters",
      meshCount: 6,
      vertices: Math.round(facts.triangles * 0.62),
      triangles: facts.triangles,
      bounds: {
        min: [-x / 2, -z / 2, 0],
        max: [x / 2, z / 2, y],
        size: [x, z, y],
      },
      materialCount: materials,
      imageCount: 1,
      meshesWithoutUV: 0,
      warnings: [],
      warningCount: 0,
      ...(facts.printed ? { printed: facts.printed } : {}),
    },
    validation: {
      status: "ok",
      errors: 0,
      warnings: 0,
      infos: 0,
      hints: 0,
      truncated: false,
      issues: [],
      guidance:
        "GLB validation found no errors or warnings. Review the exported preview and task requirements before marking ready.",
    },
    exported: {
      triangles: facts.triangles,
      exportedVertices: Math.round(facts.triangles * 0.62),
      primitivePasses: materials,
      meshInstances: 6,
      uniqueMaterials: materials,
      untexturedMaterials: 0,
      paintedMaterials: 0,
      cutoutMaterials: 0,
      tilingMaterials: 0,
      colorTextures: 1,
      images: 1,
      embeddedImageBytes: 2048,
      fileBytes: 18_432,
      dimensions: [x, y, z],
      totalParts: 6,
      warnings: [],
      warningCount: 0,
      coordinateSystem: "glTF Y-up; dimensions are X/Y/Z meters",
    },
    checks: failed
      ? {
          status: "fail",
          errors: facts.errors!,
          notes: [],
          passed: ["glTF validation", "floating parts"],
          next: "Fix these errors in the next revision; setting ready returns them as defects until they pass.",
        }
      : {
          status: "pass",
          errors: [],
          notes: [],
          passed: [
            "glTF validation",
            "floating parts",
            "z-fighting",
            "inside-out faces",
            "ground and origin",
            `triangles ${facts.triangles.toLocaleString("en-US")} ≤ 25,000`,
          ],
        },
    previewBase64: previewImage(),
    verification:
      "Saved GLB reimported and rendered in Blender (Z-up); target engine not checked. Read the image before deciding whether the revision is ready.",
    timingMs: { render: 2_400, checks: 600 },
  };
}

/** A `blender_create_model` result. */
export function created(options: {
  modelNumber: number;
  note: string;
  facts: BuildFacts;
  modules?: Record<string, string>;
}) {
  return {
    modelId: uuid(options.modelNumber),
    revisionId: revisionId(options.modelNumber),
    note: options.note,
    status: "in-progress" as const,
    revisionCount: 1,
    ...(options.modules ? { modules: options.modules } : {}),
    ...inspection(options.facts),
    timingMs: { blender: 6_800, render: 2_400, checks: 600 },
  };
}

/** A `blender_refine_model` result. */
export function refined(options: {
  modelNumber: number;
  /** The revision the refinement made, counting from 1. */
  revision: number;
  note: string;
  facts: BuildFacts;
  /** The script was patched with edits, rather than new code run on the scene. */
  edited?: boolean;
  scriptBase?: "empty" | "parent";
  modules?: Record<string, string>;
}) {
  return {
    modelId: uuid(options.modelNumber),
    revisionId: revisionId(options.modelNumber, options.revision),
    parentRevisionId: revisionId(options.modelNumber, options.revision - 1),
    ...(options.edited
      ? { editedRevisionId: revisionId(options.modelNumber, options.revision - 1) }
      : {}),
    inputFormat: options.scriptBase === "empty" ? "empty" : "blend",
    scriptBase: options.scriptBase ?? "empty",
    ...(options.modules ? { modules: options.modules } : {}),
    note: options.note,
    status: "in-progress" as const,
    revisionCount: options.revision,
    ...inspection(options.facts),
    timingMs: { blender: 5_100, render: 2_300, checks: 550 },
  };
}

/** A pack's model as `pack_context` lists it. */
export function modelEntry(options: {
  modelNumber: number;
  name: string;
  brief: string;
  status: "planned" | "in-progress" | "ready";
  revisions?: number;
  tags?: string[];
}) {
  const revisions = options.revisions ?? 1;
  return {
    id: uuid(options.modelNumber),
    name: options.name,
    brief: options.brief,
    status: options.status,
    tags: options.tags ?? [],
    folder: "Props",
    role: "deliverable",
    selectedRevisionId: revisions ? revisionId(options.modelNumber, revisions) : null,
    revisionCount: revisions,
  };
}

/** The compact `pack_context` index. */
export function packIndex(options: {
  packId: string;
  name: string;
  styleNotes?: string;
  models?: ReturnType<typeof modelEntry>[];
  modules?: unknown[];
  palettes?: Array<{ id: string; name: string }>;
}) {
  return {
    id: options.packId,
    name: options.name,
    styleNotes: options.styleNotes ?? "Chunky stylized props: flat palette colours, soft bevels.",
    styleNotesTruncated: false,
    triangleBudget: { triangles: 25_000, source: "default" },
    referenceCount: 0,
    references: [],
    modelCount: options.models?.length ?? 0,
    models: options.models ?? [],
    sceneCount: 1,
    scenes: [{ id: uuid(0x5c1), name: "Playground", objectCount: 0 }],
    palettes: options.palettes ?? [],
    ...(options.modules?.length ? { modules: options.modules } : {}),
    captureCount: 0,
    recentCaptures: [],
  };
}

/** `pack_context` model details: the index plus the model and the scripts that built it. */
export function packModelDetails(
  index: ReturnType<typeof packIndex>,
  entry: ReturnType<typeof modelEntry>,
  options: {
    modelNumber: number;
    scripts: Array<{ revisionId: string; note: string; base?: "empty" | "parent"; script: string }>;
  },
) {
  return {
    ...index,
    model: {
      ...entry,
      references: [],
      revisions: Array.from({ length: entry.revisionCount }, (_, i) => ({
        id: revisionId(options.modelNumber, i + 1),
        path: `models/${entry.id}/revisions/${i + 1}.glb`,
        source: "blender",
        note: i === 0 ? "First build." : `Revision ${i + 1}.`,
        createdAt: "2026-11-09T10:00:00.000Z",
      })),
      effectiveTriangleBudget: { triangles: 25_000, source: "default" },
      sourceScripts: options.scripts,
    },
  };
}

/** A `plan_model` result: the planned model, with no revision yet. */
export function planned(options: { modelNumber: number; name: string; brief: string }) {
  return {
    id: uuid(options.modelNumber),
    name: options.name,
    brief: options.brief,
    tags: [],
    status: "planned" as const,
    references: [],
    revisions: [],
    selectedRevisionId: null,
    folder: "Props",
    role: "deliverable",
    effectiveTriangleBudget: { triangles: 25_000, source: "default" },
  };
}

const reviewer = "GPT-6.1 Sol";

/** One model's entry in a `review` result, approved. */
export function approved(options: {
  modelNumber: number;
  name: string;
  revision?: number;
}): ModelReview & { status: "ready" } {
  return {
    modelId: uuid(options.modelNumber),
    name: options.name,
    verdict: "ready",
    revisionId: revisionId(options.modelNumber, options.revision ?? 1),
    defects: [],
    reviewer,
    status: "ready",
  };
}

/** A `review` result. */
export function reviewed(
  mode: "ready" | "blockout",
  reviews: Array<ModelReview & { status?: string }>,
): Omit<ReviewBatch, "reviews"> & { reviews: unknown[] } {
  return {
    mode,
    reviewer,
    reviews,
    images: [],
    judgeMs: 14_000,
    timingMs: { checks: 700, reviewRender: 6_000, review: 14_000 },
  };
}

/** What `edit_model` returns when it sets ready and the reviewer approves. */
export function readyEdit(options: {
  modelNumber: number;
  name: string;
  brief: string;
  revision?: number;
}) {
  const entry = modelEntry({
    modelNumber: options.modelNumber,
    name: options.name,
    brief: options.brief,
    status: "ready",
    revisions: options.revision ?? 1,
  });
  return {
    ...entry,
    references: [],
    effectiveTriangleBudget: { triangles: 25_000, source: "default" },
    readyReview: {
      verdict: "ready",
      revisionId: revisionId(options.modelNumber, options.revision ?? 1),
      defects: [],
      reviewer,
      images: [],
      timingMs: { checks: 700, reviewRender: 3_000, review: 9_000 },
    },
    timingMs: { checks: 700, reviewRender: 3_000, review: 9_000 },
  };
}

/** A `blender_inspect_model` result for the model's selected revision. */
export function inspected(options: {
  modelNumber: number;
  revision: number;
  /** Width, depth, height in Blender Z-up meters. */
  size: [number, number, number];
  triangles: number;
  objects: string[];
}) {
  const [x, y, z] = options.size;
  const each = Math.round(options.triangles / options.objects.length);
  return {
    modelId: uuid(options.modelNumber),
    revisionId: revisionId(options.modelNumber, options.revision),
    validation: inspection({ triangles: 1, dimensions: [1, 1, 1] }).validation,
    view: "perspective",
    report: {
      coordinateSystem: "Blender Z-up; dimensions are X/Y/Z meters",
      meshCount: options.objects.length,
      vertices: Math.round(options.triangles * 0.62),
      triangles: options.triangles,
      bounds: { min: [-x / 2, -y / 2, 0], max: [x / 2, y / 2, z], size: [x, y, z] },
      objects: options.objects.map((name) => ({
        name,
        vertices: Math.round(each * 0.62),
        triangles: each,
        polygons: Math.round(each / 2),
        uvLayers: ["UVMap"],
        materials: ["Palette"],
        scale: [1, 1, 1],
        negativeScale: false,
      })),
      materials: [
        { name: "Palette", usesNodes: true, nodeTypes: ["BSDF_PRINCIPLED"], images: ["palette"] },
      ],
      warnings: [],
    },
    base64: previewImage(),
    verification:
      "Saved GLB reimported and rendered in Blender (Z-up); target engine not checked. Read the image before deciding whether the revision is ready.",
    timingMs: { render: 2_100 },
  };
}

/** A `blender_query_model` result: what the code printed, and the geometry summary. */
export function queried(options: {
  modelNumber: number;
  revision: number;
  printed: string;
  triangles: number;
}) {
  const { printed: _printed, ...geometry } = inspection({
    triangles: options.triangles,
    dimensions: [1, 1, 1],
  }).geometry;
  return {
    modelId: uuid(options.modelNumber),
    revisionId: revisionId(options.modelNumber, options.revision),
    printed: options.printed,
    geometry,
    timingMs: { blender: 1_800 },
  };
}
