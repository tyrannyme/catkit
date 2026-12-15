import * as THREE from "three/webgpu";
import { tsl, type ShaderNode, type Uniform } from "./tsl.ts";

const {
  Fn,
  If,
  abs,
  cameraProjectionMatrix,
  cameraViewMatrix,
  clamp,
  dot,
  exp,
  float,
  floor,
  fract,
  int,
  length,
  max,
  min,
  mix,
  normalize,
  positionLocal,
  pow,
  smoothstep,
  step,
  uint,
  uniform,
  vec2,
  vec3,
  vec4,
} = tsl;

type Node = ShaderNode;

/**
 * A random number from 0 to 1 for a whole-number cell. It uses only integer arithmetic: the
 * usual sine hash rounds differently in each compiled copy, so neighbouring cells disagree
 * about the corner they share and the clouds tear along the grid.
 */
const scramble = (bits: Node): Node => {
  const a = bits.bitXor(bits.shiftRight(uint(15))).mul(uint(0x2c1b3c6d)) as Node;
  const b = a.bitXor(a.shiftRight(uint(12))).mul(uint(0x297a2d39)) as Node;
  return float(b.bitXor(b.shiftRight(uint(15))).shiftRight(uint(8))).div(2 ** 24);
};
const cellBits = (n: Node, prime: number): Node => uint(int(n)).mul(uint(prime));
const hash2 = Fn(([p]: [Node]) =>
  scramble(cellBits(p.x, 73856093).bitXor(cellBits(p.y, 19349663))),
);
const hash3 = Fn(([p]: [Node]) =>
  scramble(cellBits(p.x, 73856093).bitXor(cellBits(p.y, 19349663)).bitXor(cellBits(p.z, 83492791))),
);
const noise = Fn(([p]: [Node]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(f.mul(-2).add(3));
  return mix(
    mix(hash2(i), hash2(i.add(vec2(1, 0))), u.x),
    mix(hash2(i.add(vec2(0, 1))), hash2(i.add(vec2(1, 1))), u.x),
    u.y,
  );
});
/** Fractal noise with a fixed octave count, one shader function per count. */
const fbms = new Map<number, (p: Node) => Node>();
function fbm(p: Node, octaves: number): Node {
  let fn = fbms.get(octaves);
  if (!fn) {
    const built = Fn(([start]: [Node]) => {
      let sum: Node = float(0);
      let point: Node = start;
      let amplitude = 0.5;
      let total = 0;
      for (let octave = 0; octave < octaves; octave++) {
        sum = sum.add(noise(point).mul(amplitude));
        total += amplitude;
        point = vec2(
          point.x.mul(1.6).sub(point.y.mul(1.2)),
          point.x.mul(1.2).add(point.y.mul(1.6)),
        );
        amplitude *= 0.5;
      }
      return sum.div(total);
    });
    fn = (point: Node) => built(point) as Node;
    fbms.set(octaves, fn);
  }
  return fn(p);
}

/** One cloud layer: x is coverage, y is how much it faces the sun. */
function cloudLayer(p: Node, threshold: Node, edge: number, toSun: Node, octaves: number): Node {
  const density = fbm(p, octaves);
  const alpha = smoothstep(threshold, threshold.add(edge), density);
  const towardSun = fbm(p.add(toSun.mul(0.22)), octaves);
  const rim = density.sub(towardSun).mul(9);
  const core = density.sub(threshold).mul(2.5);
  return vec2(alpha, smoothstep(0.3, 0.7, rim.sub(core).add(0.62)));
}

/** 2×2 rotation as GLSL's column-major `mat2(0.8, -0.6, 0.6, 0.8) * p`. */
const turn = (p: Node) => vec2(p.x.mul(0.8).add(p.y.mul(0.6)), p.x.mul(-0.6).add(p.y.mul(0.8)));

export type SkyMaterial = THREE.MeshBasicNodeMaterial & {
  uniforms: {
    topColor: Uniform<THREE.Color>;
    horizonColor: Uniform<THREE.Color>;
    baseColor: Uniform<THREE.Color>;
    strength: Uniform<number>;
    sunColor: Uniform<THREE.Color>;
    sunDirection: Uniform<THREE.Vector3>;
    clouds: Uniform<number>;
    stars: Uniform<number>;
    seed: Uniform<THREE.Vector2>;
  };
};

/**
 * The painted sky: the zenith-to-horizon gradient, then a sun glow, stars and
 * three cloud layers when the scene asks for them. Clouds lie on a flat plane
 * overhead, so they crowd toward the horizon. Nothing moves and nothing is
 * random per frame, so a saved capture repeats exactly.
 */
export function createSkyMaterial(sunColor: THREE.Color): SkyMaterial {
  const uniforms = {
    topColor: uniform(new THREE.Color("#dce9ec")),
    horizonColor: uniform(new THREE.Color("#dce9ec")),
    baseColor: uniform(new THREE.Color("#dce9ec")),
    strength: uniform(0),
    sunColor: uniform(sunColor),
    sunDirection: uniform(new THREE.Vector3(0, 1, 0)),
    clouds: uniform(0),
    stars: uniform(0),
    seed: uniform(new THREE.Vector2()),
  };
  const u = uniforms as unknown as Record<keyof typeof uniforms, Node>;
  const material = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  }) as SkyMaterial;
  material.uniforms = uniforms;
  // Rotation only, so the sky stays at infinity, and on the far plane.
  material.vertexNode = Fn(() => {
    const view = cameraViewMatrix as Node;
    const rotated = view.mul(vec4((positionLocal as Node).mul(400), 0)).xyz;
    const clip = (cameraProjectionMatrix as Node).mul(vec4(rotated, 1));
    return vec4(clip.xy, clip.w.mul(0.999999), clip.w);
  })();
  material.colorNode = Fn(() => {
    const view = normalize(positionLocal) as Node;
    const sun = normalize(u.sunDirection) as Node;
    const painted = clamp(u.clouds.add(u.stars).mul(4), 0, 1) as Node;
    const color = mix(
      u.horizonColor,
      u.topColor,
      smoothstep(-0.15, mix(0.75, 0.28, painted), view.y),
    ).toVar() as Node;
    const facing = max(dot(view, sun), 0) as Node;
    const low = smoothstep(0.15, 0.85, sun.y).oneMinus() as Node;
    const horizon = smoothstep(0, 0.45, abs(view.y)).oneMinus();
    color.addAssign(
      painted
        .mul(u.sunColor)
        .mul(pow(facing, 6).mul(low.mul(0.35).add(0.12)).add(pow(facing, 64).mul(0.35))),
    );
    color.assign(
      mix(
        color,
        color.mul(0.6).add(u.sunColor.mul(0.5)),
        painted.mul(low).mul(horizon).mul(pow(facing, 3)).mul(0.6),
      ),
    );

    const above = smoothstep(0, 0.08, view.y);
    const night = u.stars.mul(smoothstep(0, 0.25, view.y)) as Node;
    If(night.greaterThan(0), () => {
      const scaled = view.mul(170) as Node;
      const cell = floor(scaled) as Node;
      const local = fract(scaled).sub(0.5);
      const offset = vec3(hash3(cell.add(1)), hash3(cell.add(2)), hash3(cell.add(4))).sub(
        0.5,
      ) as Node;
      const star = step(0.9, hash3(cell)).mul(
        smoothstep(0.2, 0, length(local.sub(offset.mul(0.6)))),
      ) as Node;
      const bandUv = view.xz.div(view.y.add(0.6)).mul(2.5).add(u.seed.mul(0.1));
      const band = exp(
        pow(dot(view, normalize(vec3(0.55, 0.35, -0.75))).div(0.22), 2).negate(),
      ) as Node;
      const dust = band.mul(smoothstep(0.35, 0.8, fbm(bandUv, 5)));
      color.addAssign(
        night.mul(
          star
            .mul(hash3(cell.add(7)).mul(0.8).add(0.5))
            .add(dust.mul(vec3(0.2, 0.55, 0.65)).mul(0.5)),
        ),
      );
    });

    If(u.clouds.greaterThan(0).and(view.y.greaterThan(0)), () => {
      const plane = view.xz.div(view.y.add(0.12)).add(u.seed) as Node;
      const toSun = normalize(sun.xz.add(vec2(1e-4))) as Node;
      const distant = smoothstep(0, 0.4, view.y).oneMinus() as Node;
      const shade = mix(
        mix(u.topColor, u.horizonColor, 0.22).mul(0.85).add(0.03),
        u.horizonColor,
        distant.mul(0.5),
      );
      const lit = mix(
        mix(u.horizonColor, u.sunColor, 0.65)
          .mul(mix(1.15, 0.55, u.stars))
          .add(u.sunColor.mul(pow(facing, 5)).mul(0.6)),
        u.horizonColor,
        distant.mul(0.35),
      );
      // High specks, in patches.
      const patches = smoothstep(0.35, 0.55, fbm(plane.mul(0.25).add(9), 3));
      const specks = cloudLayer(plane.mul(2.6), mix(0.68, 0.5, u.clouds), 0.04, toSun, 3);
      // Long streaks, stretched across the sky.
      const stretch = vec2(0.14, 0.9);
      const streaks = cloudLayer(
        turn(plane).mul(stretch),
        mix(0.8, 0.56, u.clouds),
        0.04,
        turn(toSun).mul(stretch),
        4,
      );
      // Broad painted shapes, warped so their edges curl.
      const broadBase = plane.mul(0.45) as Node;
      const broadUv = broadBase.add(
        vec2(fbm(broadBase.mul(0.7).add(3.1), 3), fbm(broadBase.mul(0.7).sub(5.7), 3))
          .sub(0.5)
          .mul(1.6),
      );
      const broad = cloudLayer(broadUv, mix(0.7, 0.4, u.clouds), 0.01, toSun.mul(0.45), 5);
      const coverage = above.mul(min(1, u.clouds.mul(3)));
      for (const [layer, amount] of [
        [specks, patches],
        [streaks, float(1)],
        [broad, float(1)],
      ] as const)
        color.assign(mix(color, mix(shade, lit, layer.y), layer.x.mul(amount).mul(coverage)));
    });
    return mix(u.baseColor, color, u.strength);
  })();
  return material;
}

/** Spread seeds across the noise field without large coordinates. */
export function cloudSeedOffset(seed: number, target: THREE.Vector2) {
  return target.set(((seed * 12.9898) % 61) - 30, ((seed * 78.233) % 61) - 30);
}
