import { writeGlb } from "../src/shared/glb.ts";

export const bank = {
  grid: { x: 1, y: 1 },
  edges: { xMin: "rise", xMax: "rise", yMin: "low", yMax: "high" },
};

// An unindexed GLB, so the shared diagonal also exercises vertex welding.
export function ramp(back = 1, front = 0, material = "Stone", left = -0.5) {
  const vertices = [
    [left, front, 0.5],
    [0.5, front, 0.5],
    [0.5, back, -0.5],
    [left, back, -0.5],
  ];
  const binary = new Uint8Array(
    new Float32Array([0, 1, 2, 0, 2, 3].flatMap((i) => vertices[i]!)).buffer,
  );
  return writeGlb(
    {
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
      materials: [{ name: material }],
      buffers: [{ byteLength: binary.length }],
      bufferViews: [{ buffer: 0, byteLength: binary.length }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 6, type: "VEC3" }],
    },
    binary,
  );
}
