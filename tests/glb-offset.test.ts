import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { glbOffset } from "../src/shared/glb-offset.ts";
import { parseGlb } from "../src/shared/glb.ts";
import { glb, moveGlb } from "./glb-builder.ts";

/** One triangle with normals in a "Body" node, under a root turned a quarter turn about Z. */
function triangle({ shift = [0, 0, 0], body = {}, normal = 1, color = 0.5 } = {}) {
  const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0].map((value, index) => value + shift[index % 3]!);
  const binary = new Float32Array([...positions, 0, 0, normal, 0, 0, normal, 0, 0, normal]);
  return glb(
    {
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { name: "Root", children: [1], rotation: [0, 0, 0.7071068, 0.7071068] },
        { name: "Body", mesh: 0, ...body },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, material: 0 }] }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
        { bufferView: 0, byteOffset: 36, componentType: 5126, count: 3, type: "VEC3" },
      ].map((accessor, index) =>
        index ? accessor : { ...accessor, min: positions.slice(0, 3), max: positions.slice(3, 6) },
      ),
      bufferViews: [{ buffer: 0, byteLength: 72 }],
      buffers: [{ byteLength: 72 }],
      materials: [{ pbrMetallicRoughness: { baseColorFactor: [color, color, color, 1] } }],
    },
    new Uint8Array(binary.buffer),
  );
}

const close = (actual: number[] | undefined, expected: number[]) => {
  assert.ok(actual, "expected an offset");
  for (const [axis, value] of expected.entries())
    assert.ok(Math.abs(actual[axis]! - value) < 1e-6, `${actual} ≠ ${expected}`);
};

test("an unchanged GLB has no offset; a moved node or moved vertices give the world offset", () => {
  const base = triangle();
  close(glbOffset(base, base), [0, 0, 0]);
  // The root's quarter turn makes the body's +X world +Y.
  close(glbOffset(base, triangle({ body: { translation: [0.01, 0, 0] } })), [0, 0.01, 0]);
  close(glbOffset(base, triangle({ shift: [0, 0, -0.01] })), [0, 0, -0.01]);
});

test("anything besides a move is not an offset", () => {
  const base = triangle();
  // One vertex moved alone.
  const { document, binary } = parseGlb(base);
  const bent = new Float32Array(binary!.slice().buffer);
  bent[0] = 0.2;
  assert.equal(glbOffset(base, glb(document, new Uint8Array(bent.buffer))), undefined);
  assert.equal(glbOffset(base, triangle({ normal: -1 })), undefined);
  assert.equal(glbOffset(base, triangle({ color: 0.6 })), undefined);
  assert.equal(glbOffset(base, triangle({ body: { scale: [2, 2, 2] } })), undefined);
  assert.equal(glbOffset(base, new Uint8Array([1, 2, 3])), undefined);
});

test("a whole exported model moves by its root translation", () => {
  const lantern = fs.readFileSync(new URL("../fixtures/lantern.glb", import.meta.url));
  close(glbOffset(lantern, moveGlb(lantern, [0, 0, 0.01])), [0, 0, 0.01]);
});
