import fs from "node:fs";
import path from "node:path";
import { runBlenderJob } from "../agent/lib/blender-job.ts";

/** The Kenney models a style benchmark result stands beside, left to right after it. */
export const stageFixtures = ["cart.glb", "lantern.glb", "tree.glb"] as const;

/**
 * A row of models on a ground plane, each at its own scale: the model first, then
 * the given GLBs. The job then renders the row like a review sheet's perspective
 * view, with the same lights and colour handling, so the model can be judged in
 * the set it should belong to.
 */
function stageScript(others: string[]): string {
  return `
import bpy
from mathutils import Vector

def catkit_stage_bounds(objects):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    points = [
        obj.evaluated_get(depsgraph).matrix_world @ Vector(corner)
        for obj in objects if obj.type == "MESH"
        for corner in obj.evaluated_get(depsgraph).bound_box
    ]
    low = Vector(tuple(min(point[axis] for point in points) for axis in range(3)))
    high = Vector(tuple(max(point[axis] for point in points) for axis in range(3)))
    return low, high

def catkit_stage_roots(objects):
    return [obj for obj in objects if obj.parent is None or obj.parent not in objects]

bpy.context.view_layer.update()
groups = [list(catkit_scene.objects)]
for path in ${JSON.stringify(others)}:
    before = set(catkit_scene.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    groups.append([obj for obj in catkit_scene.objects if obj not in before])
bpy.context.view_layer.update()
# Side by side along X, a fifth of the widest model apart, each kept at its height.
widths = []
for objects in groups:
    low, high = catkit_stage_bounds(objects)
    widths.append((low, high))
gap = max(high.x - low.x for low, high in widths) * 0.2
cursor = 0.0
for objects, (low, high) in zip(groups, widths):
    shift = Vector((cursor - low.x, -(low.y + high.y) / 2, 0))
    for root in catkit_stage_roots(objects):
        root.location += shift
    cursor += (high.x - low.x) + gap
bpy.context.view_layer.update()
low, high = catkit_stage_bounds(list(catkit_scene.objects))
margin = max(high.x - low.x, high.y - low.y) * 0.08
bpy.ops.mesh.primitive_plane_add(location=((low.x + high.x) / 2, (low.y + high.y) / 2, 0))
ground = bpy.context.active_object
ground.name = "CatKit stage ground"
ground.scale = ((high.x - low.x) / 2 + margin, (high.y - low.y) / 2 + margin, 1)
material = bpy.data.materials.new("CatKit stage ground")
material.use_nodes = True
material.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.42, 0.42, 0.40, 1)
ground.data.materials.append(material)
bpy.context.view_layer.update()
`;
}

/** Renders the model beside the Kenney stage fixtures; needs Blender on CATKIT_BLENDER_PORT. */
export async function renderStage(model: Buffer, fixtureRoot: string): Promise<Buffer> {
  const root = process.env.CATKIT_APP_ROOT ?? process.cwd();
  const inspect = fs.readFileSync(path.join(root, "scripts/blender_inspect.py"), "utf8");
  const result = await runBlenderJob({
    input: model,
    code: `${stageScript(stageFixtures.map((file) => path.join(fixtureRoot, file)))}\ncatkit_view = "perspective"\ncatkit_checks = False\ncatkit_camera_distance = 2.9\n${inspect}`,
    userPrompt: "Stage a benchmark result beside the pack's Kenney models",
    exportModel: false,
    artifacts: ["preview.png"],
  });
  const image = result.artifacts["preview.png"];
  if (!image) throw new Error("Blender did not produce the staged render.");
  return image;
}
