import { inspectGlbComplexity } from "./glb-complexity.ts";
import { parseGlb, writeGlb } from "./glb.ts";

type Manifest = {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { name?: string; translation?: number[]; children?: number[] }[];
};

/**
 * The GLB moved so its vertices rest on Y = 0, centred on X and Z, under one new root
 * node. Geometry and the binary chunk are untouched. Tripo centres models on the origin,
 * which leaves half of each one below the ground.
 */
export function groundGlb(bytes: Uint8Array): {
  bytes: Uint8Array;
  offset: [number, number, number];
} {
  const bounds = inspectGlbComplexity(bytes).bounds;
  if (!bounds) return { bytes, offset: [0, 0, 0] };
  const { min, max } = bounds;
  const offset: [number, number, number] = [
    -(min[0] + max[0]) / 2,
    -min[1],
    -(min[2] + max[2]) / 2,
  ];
  if (offset.every((value) => Math.abs(value) < 0.0005)) return { bytes, offset: [0, 0, 0] };
  const { document, binary } = parseGlb(bytes);
  const manifest = document as Manifest;
  const scene = manifest.scenes?.[manifest.scene ?? 0];
  if (!scene?.nodes?.length) return { bytes, offset: [0, 0, 0] };
  manifest.nodes ??= [];
  manifest.nodes.push({ name: "Grounded", translation: offset, children: scene.nodes });
  scene.nodes = [manifest.nodes.length - 1];
  return { bytes: writeGlb(manifest, binary), offset };
}
