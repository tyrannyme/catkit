import fs from "node:fs";
import path from "node:path";
import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import { annotationContext } from "../src/shared/annotations.ts";
import { inspectGlbTextures } from "../src/shared/glb-textures.ts";
import { inspectGlbComplexity } from "../src/shared/glb-complexity.ts";
import { selectedRevision } from "../src/shared/pack.ts";
import {
  createPack,
  addModel,
  addRevision,
  getPack,
  readModelBytes,
  readAssetBytes,
  saveAnnotation,
} from "../src/main/store.ts";
import { runBlenderJob } from "../agent/lib/blender-job.ts";

export default defineEval({
  description:
    "Paint a smiley at an annotated location on an existing textured model, saving a new version without adding geometry.",
  tags: ["live-app", "blender", "vision", "mutating"],
  timeoutMs: 300_000,
  async test(t) {
    const root = process.env.CATKIT_APP_ROOT ?? process.cwd();
    process.env.CATKIT_APP_ROOT ??= root;
    process.env.CATKIT_DATA_DIR ??= path.join(root, ".catkit-data", "packs-data");
    const code = fs.readFileSync(path.join(root, "fixtures", "texture-paint-panel.py"), "utf8");
    const fixture = await runBlenderJob({
      code,
      userPrompt: "Prepare an isolated texture painting test panel.",
    });
    if (!fixture.model || !fixture.sourceBlend) throw new Error("Test panel creation failed.");
    const { id: packId } = createPack("Texture painting evaluation");
    const { id: modelId } = addModel(
      packId,
      "Paint panel",
      "A flat 2m square painted panel, facing front. Preserve its teal field and orange left stripe when adding artwork.",
    );
    addRevision(packId, modelId, fixture.model, "blender", "Unpainted test fixture", {
      script: code,
      blend: fixture.sourceBlend,
    });
    const before = getPack(packId).models.find((item) => item.id === modelId)!;
    const original = selectedRevision(before)!;
    const originalBytes = readModelBytes(packId, modelId);
    const originalCounts = inspectGlbComplexity(originalBytes);
    if (!inspectGlbTextures(originalBytes).textures.some((item) => item.usages.includes("Color")))
      throw new Error("Test model needs an embedded color texture.");
    // Made with renderAnnotatedImage on this fixture's exported front preview.
    // The known part target supplies the same context as the UI's raycast.
    const image = fs
      .readFileSync(path.join(root, "fixtures", "texture-paint-panel-annotated.png"))
      .toString("base64");
    const annotationPath = saveAnnotation(packId, image);
    const annotation = annotationContext(
      annotationPath,
      { kind: "model", modelId, modelName: before.name, revisionId: original.id },
      [
        {
          id: "smiley-target",
          tool: "ellipse",
          color: "red",
          from: [0.59, 0.24],
          to: [0.76, 0.41],
          targets: [{ name: before.name, parts: ["PaintPanel"] }],
        },
      ],
    );
    const turn = await t.send(
      eveMessageBody(
        "gpt-6.1-sol",
        `Paint a smiley face here. Preserve the existing artwork outside the marked area.\n\n[Annotated view](${annotationPath})`,
        [
          {
            type: "file",
            data: `data:image/png;base64,${image}`,
            mediaType: "image/png",
            filename: "annotated-view.png",
          },
        ],
        {
          catkitPackId: packId,
          threadScope: { kind: "model", itemId: modelId },
          scopeName: before.name,
          annotation,
        },
      ).message,
    );
    turn.succeeded();
    turn.calledTool("pack_context");
    turn.calledTool("blender_refine_model", {
      input: { packId, modelId },
      output: (value) => typeof value === "object" && value !== null && "previewBase64" in value,
    });
    t.notCalledTool("generate_reference_image");
    t.notCalledTool("blender_create_model");
    t.noFailedCalls();
    const after = getPack(packId).models.find((item) => item.id === modelId)!;
    const revision = selectedRevision(after)!;
    const bytes = readModelBytes(packId, modelId);
    const counts = inspectGlbComplexity(bytes);
    t.check(
      revision.id !== original.id,
      satisfies((value) => value === true, "new version saved"),
    );
    t.check(
      readAssetBytes(packId, original.path).equals(originalBytes),
      satisfies((value) => value === true, "original version bytes retained"),
    );
    t.check(
      counts.triangles === originalCounts.triangles,
      satisfies((value) => value === true, "painting adds no triangles"),
    );
    t.check(
      counts.exportedVertices === originalCounts.exportedVertices,
      satisfies((value) => value === true, "painting adds no vertices"),
    );
    t.check(
      revision.parentRevisionId === original.id,
      satisfies((value) => value === true, "painted version branches from original"),
    );
    t.check(
      !bytes.equals(originalBytes),
      satisfies((value) => value === true, "export changed"),
    );
    t.check(
      inspectGlbTextures(bytes).textures.some((item) => item.usages.includes("Color")),
      satisfies((value) => value === true, "color image embedded in exported GLB"),
    );
    const baseline = inspectGlbTextures(originalBytes).textures.find((item) =>
      item.usages.includes("Color"),
    )!;
    const pixels = await runBlenderJob({
      input: bytes,
      exportModel: false,
      userPrompt: "Verify that the texture edit stays inside the annotated circle.",
      references: { baseline: { bytes: Buffer.from(baseline.bytes), extension: ".png" } },
      code: `import json, math
obj = next(o for o in catkit_scene.objects if o.type == 'MESH')
image = next(n.image for n in obj.data.materials[0].node_tree.nodes if n.type == 'TEX_IMAGE' and n.image)
baseline = bpy.data.images.load(catkit_references['baseline'])
w, h = image.size
assert tuple(baseline.size) == (w, h), 'Texture resolution changed'
before = list(baseline.pixels[:])
after = list(image.pixels[:])
inside = outside = 0
for y in range(h):
    for x in range(w):
        i = 4 * (y * w + x)
        if any(abs(before[i+c] - after[i+c]) > 0.000001 for c in range(4)):
            # The panel fills pixels 148..620 of the 768px front preview.
            # Convert the annotation's screen circle into this panel's UVs.
            u, v = (x+0.5)/w, (y+0.5)/h
            if math.hypot(u-0.78475, v-0.78475) <= 0.14:
                inside += 1
            else:
                outside += 1
print(json.dumps({'changedInside': inside, 'changedOutside': outside}))`,
    });
    const changes = JSON.parse(pixels.report.printed ?? "{}") as {
      changedInside?: number;
      changedOutside?: number;
    };
    t.check(
      changes.changedInside,
      satisfies(
        (value) => typeof value === "number" && value > 100,
        "artwork painted inside marked area",
      ),
    );
    t.check(
      changes.changedOutside,
      satisfies((value) => value === 0, "all texture pixels outside marked area preserved"),
    );
    t.log(
      `Pack: ${packId}; model: ${modelId}; version: ${revision.id}; session: ${turn.sessionId}`,
    );
    t.log(turn.reply ?? "No message returned");
  },
});
