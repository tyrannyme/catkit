import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createViewportAgent } from "../src/renderer/viewport-agent.ts";
import type { Pack, PlaygroundScene } from "../src/shared/pack.ts";
import type { PlaygroundCamera } from "../src/shared/playground-agent.ts";
import type { createViewportNavigation } from "../src/renderer/viewport-navigation.ts";

test("agent inspection and framing omit hidden objects from scene bounds", async () => {
  const visibleId = "11111111-1111-4111-8111-111111111111";
  const hiddenId = "22222222-2222-4222-8222-222222222222";
  const modelId = "33333333-3333-4333-8333-333333333333";
  const scene = {
    id: "44444444-4444-4444-8444-444444444444",
    objects: [
      { id: visibleId, modelId, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      { id: hiddenId, modelId, position: [100, 0, 0], rotation: [0, 0, 0], scale: 1, hidden: true },
    ],
  } as PlaygroundScene;
  const pack = {
    id: "55555555-5555-4555-8555-555555555555",
    models: [
      {
        id: modelId,
        name: "Box",
        selectedRevisionId: "revision",
        revisions: [{ id: "revision", path: "box.glb" }],
      },
    ],
    captures: [],
  } as unknown as Pack;
  const makeRoot = (x: number, visible: boolean) => {
    const root = new THREE.Group();
    root.position.x = x;
    root.visible = visible;
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    return root;
  };
  const objects = new Map([
    [visibleId, { root: makeRoot(0, true), key: `${pack.id}:box.glb` }],
    [hiddenId, { root: makeRoot(100, false), key: `${pack.id}:box.glb` }],
  ]);
  const camera: PlaygroundCamera = {
    position: [0, 2, 8],
    target: [0, 0, 0],
    projection: "perspective",
    fov: 36,
  };
  let framed: THREE.Box3 | undefined;
  const navigation = {
    getCamera: () => camera,
    setCamera: () => {},
    frame: (box: THREE.Box3) => {
      framed = box.clone();
    },
  } as unknown as ReturnType<typeof createViewportNavigation>;
  const agent = createViewportAgent({
    renderer: {
      getDrawingBufferSize: (target: THREE.Vector2) => target.set(640, 480),
      getSize: (target: THREE.Vector2) => target.set(640, 480),
    },
    navigation,
    state: () => ({ pack, scene, mode: "playground" }),
    objects: () => objects,
    environmentBounds: () => new THREE.Box3(),
    selected: () => [hiddenId],
    pending: () => false,
    animating: () => false,
    busy: () => false,
    disposed: () => false,
    errors: () => new Map(),
    capture: async () => "pixels",
    draw: () => {},
    animateCamera: async () => {},
  });
  const inspection = await agent(pack.id, scene.id, { type: "inspect" });
  assert.equal(inspection.objects.find((item) => item.id === hiddenId)?.hidden, true);
  assert.ok(inspection.objects.find((item) => item.id === hiddenId)?.bounds);
  assert.ok(inspection.bounds!.max[0] < 1);
  assert.equal(inspection.selectedObjectId, hiddenId, "outline selection survives hiding");

  await agent(pack.id, scene.id, { type: "camera", frameAll: true });
  assert.ok(framed);
  assert.ok(framed.max.x < 1);
  await assert.rejects(
    agent(pack.id, scene.id, { type: "camera", frameObjectIds: [hiddenId] }),
    /hidden and cannot be framed/,
  );
});
