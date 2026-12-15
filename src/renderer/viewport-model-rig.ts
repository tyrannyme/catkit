import * as THREE from "three";

/** A model's bones that hang from another bone, each drawn from its parent's joint. */
function jointedBones(root: THREE.Object3D): THREE.Bone[] {
  const bones: THREE.Bone[] = [];
  root.traverse((object) => {
    if (object instanceof THREE.Bone && object.parent instanceof THREE.Bone) bones.push(object);
  });
  return bones;
}

/** Whether a model has bones to draw. */
export const hasRig = (root: THREE.Object3D) => jointedBones(root).length > 0;

/** Blender's octahedral bone, one unit long up +Y: widest a tenth of the way along. */
function boneGeometry() {
  const w = 0.1;
  const head = [0, 0, 0];
  const tail = [0, 1, 0];
  const ring = [
    [w, w, 0],
    [0, w, w],
    [-w, w, 0],
    [0, w, -w],
  ];
  const positions: number[] = [];
  for (let index = 0; index < 4; index += 1) {
    const a = ring[index]!;
    const b = ring[(index + 1) % 4]!;
    positions.push(...head, ...b, ...a, ...a, ...b, ...tail);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
}

const up = new THREE.Vector3(0, 1, 0);
const start = new THREE.Vector3();
const end = new THREE.Vector3();
const direction = new THREE.Vector3();
const rotation = new THREE.Quaternion();
const size = new THREE.Vector3();
const matrix = new THREE.Matrix4();

/**
 * Draw the model's bones in front of it, as Blender's octahedral bones with In Front on:
 * each runs from its parent's joint to its own, a light translucent fill with dark
 * edges so it reads over light and dark models. `content` is the loaded model, not the
 * group around it, whose ghost copies have bones of their own.
 */
export function createModelRigOverlay(content: THREE.Object3D, world: THREE.Object3D) {
  const bones = jointedBones(content);
  const geometry = boneGeometry();
  const overlay = {
    depthTest: false,
    depthWrite: false,
    transparent: true,
    toneMapped: false,
  };
  const fillMaterial = new THREE.MeshBasicMaterial({
    ...overlay,
    color: 0xf2f2f2,
    opacity: 0.55,
    side: THREE.DoubleSide,
  });
  const edgeMaterial = new THREE.MeshBasicMaterial({
    ...overlay,
    color: 0x0c0d0f,
    opacity: 0.9,
    wireframe: true,
  });
  const fill = new THREE.InstancedMesh(geometry, fillMaterial, bones.length);
  const edges = new THREE.InstancedMesh(geometry, edgeMaterial, bones.length);
  edges.instanceMatrix = fill.instanceMatrix;
  const rig = new THREE.Group();
  rig.name = "Model rig";
  for (const mesh of [fill, edges]) {
    // The bones move with clips; their bounds are wherever the pose puts them.
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    rig.add(mesh);
  }
  fill.renderOrder = 2;
  edges.renderOrder = 3;
  // The world draws after the model's bones have their pose for the frame.
  rig.updateMatrixWorld = function (force) {
    bones.forEach((bone, index) => {
      start.setFromMatrixPosition(bone.parent!.matrixWorld);
      end.setFromMatrixPosition(bone.matrixWorld);
      direction.subVectors(end, start);
      const length = direction.length();
      rotation.setFromUnitVectors(up, length > 0 ? direction.divideScalar(length) : up);
      matrix.compose(start, rotation, size.setScalar(length));
      fill.setMatrixAt(index, matrix);
    });
    fill.instanceMatrix.needsUpdate = true;
    THREE.Group.prototype.updateMatrixWorld.call(this, force);
  };
  world.add(rig);
  return {
    dispose() {
      rig.removeFromParent();
      geometry.dispose();
      fillMaterial.dispose();
      edgeMaterial.dispose();
      fill.dispose();
      edges.dispose();
    },
  };
}
