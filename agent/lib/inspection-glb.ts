import { parseGlb, writeGlb } from "../../src/shared/glb.ts";
import { glbClips } from "../../src/shared/glb-clips.ts";
import type { GlbDocument } from "../../src/shared/glb-complexity.ts";

type InspectionDocument = GlbDocument & {
  animations?: Array<{
    channels: Array<{ target: { node?: number; path: string } }>;
  }>;
};

/** Keep transforms, joints and their animation even when only one mesh is drawn.
 * Select before import so Blender's renaming of nodes cannot change the match.
 */
export function inspectionGlb(bytes: Buffer, node?: string, clip?: string, seconds = 0) {
  const { document: raw, binary } = parseGlb(bytes);
  const document = raw as InspectionDocument;
  const nodes = document.nodes ?? [];
  if (node) {
    const matches = nodes.filter((item) => item.name === node);
    if (!matches.length) throw new Error(`No GLB node named "${node}".`);
    if (matches.length > 1) throw new Error(`More than one GLB node is named "${node}".`);
    const selected = matches[0]!;
    const keep = new Set([selected]);
    // A named group includes its meshes. A mesh can be inspected by itself.
    if (selected.mesh === undefined)
      for (const item of keep) for (const index of item.children ?? []) keep.add(nodes[index]!);
    if (![...keep].some((item) => item.mesh !== undefined))
      throw new Error(`GLB node "${node}" has no mesh to inspect.`);
    for (const item of nodes) {
      if (keep.has(item)) continue;
      delete item.mesh;
      delete item.skin;
    }
  }
  if (clip) {
    const clips = glbClips(bytes);
    const index = clips.findIndex((item) => item.name === clip);
    if (index < 0) throw new Error(`No clip named "${clip}".`);
    const duration = clips[index]!.seconds;
    if (seconds > duration) throw new Error(`Clip "${clip}" ends at ${duration} seconds.`);
    // Blender activates the first clip. Weight channels need a target mesh.
    const animation = document.animations![index]!;
    animation.channels = animation.channels.filter(
      ({ target }) => target.path !== "weights" || nodes[target.node!]?.mesh !== undefined,
    );
    document.animations = animation.channels.length ? [animation] : [];
  } else {
    delete document.animations;
  }
  return Buffer.from(writeGlb(document, binary));
}
