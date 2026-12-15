import * as T from "three";
import type { Particle } from "../shared/effect-player.ts";

/**
 * How wide a particle near the eye may get on screen, in thousandths of the picture's height.
 * Sparks turn into planks first, and a trail passing the eye into a bar. A cloud falls apart into
 * dots when its balls (`body`, with glows and shards) shrink too soon.
 */
export const screenWidths = { streak: 25, ribbon: 70, body: 500 };

/** Keep draw objects across frames. The simulation works in mm, Three scenes in metres. */
export function effectDrawing(world: T.Scene, widest = screenWidths) {
  const sphere = new T.IcosahedronGeometry(1, 2);
  // A fading sphere represents a volume. Shorter paths at its rim contribute
  // less opacity, so overlapping puffs don't outline one another.
  const puff = new T.IcosahedronGeometry(1, 4);
  const vertices = puff.getAttribute("position");
  const rgba = new T.BufferAttribute(new Float32Array(vertices.count * 4), 4);
  for (let i = 0; i < vertices.count; i++)
    rgba.setXYZW(i, 1, 1, 1, Math.max(0, vertices.getZ(i)) ** 3);
  puff.setAttribute("color", rgba);
  const glow = new T.IcosahedronGeometry(1, 3);
  const normals = glow.getAttribute("position");
  const ramp = new T.BufferAttribute(new Float32Array(normals.count * 3), 3);
  for (let i = 0; i < normals.count; i++) {
    // Any darker and a white glow turns grey against a bright sky.
    const value = 0.8 + 0.2 * Math.max(0, normals.getZ(i));
    ramp.setXYZ(i, value, value, value);
  }
  glow.setAttribute("color", ramp);
  const triangle = new T.BufferGeometry().setAttribute(
    "position",
    new T.Float32BufferAttribute([-0.8, -0.45, 0, 0.7, -0.6, 0, 0, 1, 0], 3),
  );
  triangle.computeVertexNormals();
  type Mesh = T.Mesh<T.BufferGeometry, T.MeshBasicMaterial | T.MeshLambertMaterial>;
  const pools: Record<Particle["kind"]["shape"], Mesh[]> = {
    ball: [],
    shard: [],
    glow: [],
    ribbon: [],
    streak: [],
  };
  const softPool: Mesh[] = [];
  const stripGeometry = () => {
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(new Float32Array(12), 3));
    geo.setAttribute("color", new T.BufferAttribute(new Float32Array(16), 4));
    geo.setIndex([0, 1, 2, 2, 1, 3]);
    return geo;
  };
  const clear = (mesh: Mesh) => {
    world.remove(mesh);
    mesh.material.dispose();
    if (
      mesh.geometry !== glow &&
      mesh.geometry !== sphere &&
      mesh.geometry !== puff &&
      mesh.geometry !== triangle
    )
      mesh.geometry.dispose();
  };
  return {
    draw(particles: Particle[], camera: T.Camera, sky?: number, plain = false) {
      let softCount = 0;
      const used = { ball: 0, shard: 0, glow: 0, ribbon: 0, streak: 0 };
      const strips = new Map<number, { point: Particle; side: T.Vector3 }>();
      const eye = camera.getWorldPosition(new T.Vector3()).multiplyScalar(1000);
      const [lens, ortho] = [
        camera.projectionMatrix.elements[5]!,
        "isOrthographicCamera" in camera,
      ];
      const narrow = (radius: number, at: T.Vector3, limit: number) =>
        Math.min(radius, ((limit / 1000) * (ortho ? 1000 : eye.distanceTo(at))) / lens);
      const color = (p: Particle) => {
        const c = new T.Color(p.color);
        return sky === undefined ? c : c.lerp(new T.Color(sky), 1 - p.opacity);
      };
      for (const p of particles) {
        const shape = p.kind.shape,
          line = shape === "ribbon" || shape === "streak";
        const prior = shape === "ribbon" ? strips.get(p.strip) : undefined;
        if (shape === "ribbon" && !prior) {
          strips.set(p.strip, { point: p, side: new T.Vector3() });
          continue;
        }
        const soft = shape === "ball" && !!p.kind.fade && sky === undefined && !plain;
        const pool = soft ? softPool : pools[shape],
          index = soft ? softCount++ : used[shape]++;
        let mesh = pool[index];
        if (!mesh) {
          const lit = shape === "ball" || shape === "shard";
          const material = lit ? new T.MeshLambertMaterial() : new T.MeshBasicMaterial();
          material.transparent = true;
          material.depthWrite = false;
          material.toneMapped = false;
          material.vertexColors = line || soft || shape === "glow";
          if (line || shape === "shard") material.side = T.DoubleSide;
          mesh = new T.Mesh(
            shape === "glow"
              ? glow
              : soft
                ? puff
                : line
                  ? stripGeometry()
                  : shape === "shard"
                    ? triangle
                    : sphere,
            material,
          );
          mesh.userData = { shape, isParticleEmitter: true };
          mesh.frustumCulled = false;
          world.add(mesh);
          pool[index] = mesh;
        }
        mesh.visible = true;
        mesh.position.copy(p.center).multiplyScalar(0.001);
        if (line) {
          const end =
            prior?.point.center ??
            p.center.clone().addScaledVector(p.motion, -(p.kind.stretch ?? 3) / 60);
          const delta = end.clone().sub(p.center);
          const side = delta.clone().cross(eye.clone().sub(p.center)).normalize();
          if (side.lengthSq() === 0) side.set(1, 0, 0).applyQuaternion(camera.quaternion);
          if (prior && side.dot(prior.side) < 0) side.negate();
          const tail = prior?.point ?? p;
          const old = prior?.side.lengthSq() ? prior.side : side;
          if (prior) strips.set(p.strip, { point: p, side });
          const widths = [
            narrow(p.radius, p.center, widest[shape]),
            narrow(tail.radius, end, widest[shape]),
          ];
          const pos = mesh.geometry.getAttribute("position"),
            colors = mesh.geometry.getAttribute("color");
          for (let j = 0; j < 4; j++) {
            const knot = j < 2 ? p : tail;
            const v = (j < 2 ? side : old)
              .clone()
              .multiplyScalar((j % 2 ? 1 : -1) * widths[j >> 1]!);
            if (j >= 2) v.add(delta);
            pos.setXYZ(j, v.x / 1000, v.y / 1000, v.z / 1000);
            const c = color(knot);
            colors.setXYZW(j, c.r, c.g, c.b, sky === undefined ? knot.opacity : 1);
          }
          pos.needsUpdate = colors.needsUpdate = true;
        } else {
          mesh.scale.setScalar(narrow(p.radius, p.center, widest.body) * 0.001);
          mesh.material.color.copy(color(p));
          if (sky !== undefined && mesh.material instanceof T.MeshLambertMaterial) {
            mesh.material.color.setHex(p.color).multiplyScalar(p.opacity);
            mesh.material.emissive.setHex(sky).multiplyScalar(1 - p.opacity);
          }
          mesh.material.opacity = sky === undefined ? p.opacity : 1;
          if (shape === "shard")
            mesh.rotation.set(
              p.age * 0.14 + (p.seed % 37),
              p.age * 0.21,
              (p.seed % 17) + p.age * 0.1,
            );
        }
        if (soft || shape === "glow") mesh.lookAt(camera.getWorldPosition(new T.Vector3()));
        mesh.updateMatrixWorld(true);
      }
      for (let i = softCount; i < softPool.length; i++) softPool[i]!.visible = false;
      for (const shape of Object.keys(pools) as (keyof typeof pools)[]) {
        const pool = pools[shape];
        for (let index = used[shape]; index < pool.length; index++) pool[index]!.visible = false;
      }
    },
    dispose() {
      for (const pool of Object.values(pools)) {
        pool.forEach(clear);
        pool.length = 0;
      }
      softPool.forEach(clear);
      puff.dispose();
      glow.dispose();
      sphere.dispose();
      triangle.dispose();
    },
  };
}
