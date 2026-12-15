import type { ToolStub } from "eve/evals";
import { arrangementSchema } from "../../agent/tools/arrange_playground.ts";
import type { ColorSlot } from "../../src/shared/instance-colors.ts";
import { named, type Sample, type ToolUse } from "./grading.ts";
import { reply } from "./harness.ts";
import { modelEntry, packIndex, previewImage, revisionId, uuid } from "./world.ts";

type Vector = [number, number, number];

/** A ready model of the Market Props pack, with its size in Y-up meters and its colour slots. */
type Prop = { number: number; name: string; size: Vector; slots: ColorSlot[] };

const slot = (name: string, color: string): ColorSlot => ({
  name,
  kind: "material",
  material: name,
  color,
});

export const props = {
  barrel: {
    number: 1,
    name: "Barrel",
    size: [0.6, 0.9, 0.6],
    slots: [slot("Wood", "#8a5a36"), slot("Iron", "#4a4a50")],
  },
  crate: { number: 2, name: "Crate", size: [0.8, 0.6, 0.8], slots: [slot("Wood", "#a8743e")] },
  lantern: {
    number: 3,
    name: "Lantern",
    size: [0.3, 0.5, 0.3],
    slots: [slot("Metal", "#2f2f35"), slot("Glass", "#f2d89a")],
  },
  table: {
    number: 4,
    name: "Round Table",
    size: [1.2, 0.75, 1.2],
    slots: [slot("Wood", "#7a4e2c")],
  },
  stool: { number: 5, name: "Stool", size: [0.4, 0.45, 0.4], slots: [slot("Wood", "#946235")] },
} satisfies Record<string, Prop>;

/** A placed copy of a prop: its id is `uuid(0x700 + n)`. */
export type Placed = { n: number; prop: Prop; position: Vector; yaw?: number };

export const sceneId = uuid(0x5c1);
export const objectId = (n: number) => uuid(0x700 + n);

/** Its origin is at the bottom centre, as CatKit builds models. */
const boundsOf = ({ prop, position: [x, y, z] }: Placed) => ({
  min: [x - prop.size[0] / 2, y, z - prop.size[2] / 2] as Vector,
  max: [x + prop.size[0] / 2, y + prop.size[1], z + prop.size[2] / 2] as Vector,
});

const sceneObject = ({ n, prop, position, yaw = 0 }: Placed) => ({
  id: objectId(n),
  modelId: uuid(prop.number),
  position,
  rotation: [0, yaw, 0],
  scale: 1,
});

function scene(placed: Placed[], lights?: unknown[]) {
  return {
    id: sceneId,
    name: "Playground",
    objects: placed.map(sceneObject),
    groups: [],
    background: "cream",
    ground: "plain",
    lighting: "studio",
    camera: [4, 3, 6],
    cameraTarget: [0, 0.5, 0],
    ...(lights ? { lights } : {}),
  };
}

/** What `playground_context` returns for the scene: the objects, their loaded bounds and colour slots. */
function inspection(
  packId: string,
  placed: Placed[],
  lights?: unknown[],
  models: Prop[] = Object.values(props),
) {
  const boxes = placed.map(boundsOf);
  return {
    packId,
    sceneId,
    scene: scene(placed, lights),
    models: models.map((prop) => ({
      id: uuid(prop.number),
      name: prop.name,
      selectedRevisionId: revisionId(prop.number),
    })),
    captures: [],
    camera: {
      position: [4, 3, 6],
      target: [0, 0.5, 0],
      projection: "perspective",
      fov: 45,
    },
    objects: placed.map((item, index) => ({
      id: objectId(item.n),
      modelId: uuid(item.prop.number),
      bounds: boxes[index],
      groundHeight: 0,
    })),
    bounds: boxes.length
      ? {
          min: [0, 1, 2].map((axis) => Math.min(...boxes.map((box) => box.min[axis]!))),
          max: [0, 1, 2].map((axis) => Math.max(...boxes.map((box) => box.max[axis]!))),
        }
      : null,
    width: 1280,
    height: 720,
    selectedObjectId: null,
    modelColors: Object.fromEntries(
      [...new Set(placed.map((item) => item.prop))].map((prop) => [uuid(prop.number), prop.slots]),
    ),
    hdris: [],
    base64: previewImage(),
  };
}

/**
 * The tools of a pack whose playground holds `placed`: pack_context, playground_context
 * and arrange_playground, which answers every call with `after`, its objects counted as
 * the ones it created. playground_context shows `placed` the first time and `after`
 * from then on, so a look after arranging sees the change. Camera, capture and every
 * other tool are unavailable.
 */
export function playgroundStubs(options: {
  packId: string;
  placed: Placed[];
  /** The scene arrange_playground answers with. */
  after: Placed[];
  models?: Prop[];
  modelSpots?: Array<{ modelId: string; count: number; names: string[] }>;
  /** The scene's lights after arranging, as the call is expected to add them. */
  lights?: unknown[];
}): ToolStub[] {
  const { packId, placed, after, lights } = options;
  // Through JSON, as reply() does, so what the model reads is exactly what the stub holds.
  const look = (scenePlaced: Placed[], sceneLights?: unknown[]) => ({
    response: JSON.parse(
      JSON.stringify({
        ...inspection(packId, scenePlaced, sceneLights, options.models),
        modelSpots: options.modelSpots,
      }),
    ),
  });
  const known = new Set(placed.map((item) => item.n));
  return [
    reply(
      "pack",
      "pack_context",
      packIndex({
        packId,
        name: "Market Props",
        models: (options.models ?? Object.values(props)).map((prop) =>
          modelEntry({
            modelNumber: prop.number,
            name: prop.name,
            brief: `A ${prop.name.toLowerCase()}, ${prop.size[0]} m wide and ${prop.size[1]} m tall.`,
            status: "ready",
          }),
        ),
      }),
    ),
    { id: "look", tool: "playground_context", outcomes: [look(placed), look(after, lights)] },
    reply("arrange", "arrange_playground", {
      scene: scene(after, lights),
      createdObjectIds: after.filter((item) => !known.has(item.n)).map((item) => objectId(item.n)),
      hdriChanged: false,
      groupsChanged: false,
      createdGroupIds: [],
    }),
  ];
}

/** Arrange calls the schema rejects, with zod's reason, and the first one it accepts. */
export function arrangeCalls(sample: Sample) {
  const problems: string[] = [];
  let first: ReturnType<typeof arrangementSchema.parse> | undefined;
  for (const use of named(sample.uses, "arrange_playground") as ToolUse[]) {
    const parsed = arrangementSchema.safeParse(use.input);
    if (!parsed.success) {
      problems.push(`arrange_playground rejected: ${parsed.error.issues[0]?.message ?? "invalid"}`);
      continue;
    }
    first ??= parsed.data;
  }
  if (!named(sample.uses, "arrange_playground").length) problems.push("never arranged the scene");
  return { problems, first };
}
