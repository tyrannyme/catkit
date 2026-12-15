import { effectSize, continuousStrip } from "./effects.ts";
import { Vector3, Quaternion } from "three";
import type { EffectSet, Kind } from "./effects.ts";

export interface Mount {
  position?: Vector3;
  rotation?: Quaternion;
  velocity?: Vector3;
  wind?: Vector3;
  amount?: number;
  tint?: string;
  /** It is here without having moved here, so ribbons break and no births spread on the way. */
  jumped?: boolean;
}
export interface Particle {
  name: string;
  kind: Kind;
  age: number;
  life: number;
  seed: number;
  scale: number;
  tint: string;
  local: boolean;
  position: Vector3;
  velocity: Vector3;
  center: Vector3;
  /** What a streak follows. */
  motion: Vector3;
  /** What is left of the velocity it got from the mount, for a kind that streaks by its own. */
  carried: Vector3;
  radius: number;
  color: number;
  opacity: number;
  strip: number;
  childStrip: number;
}
const zero = new Vector3(),
  identity = new Quaternion();
function mix(seed: number, n: number) {
  let x = seed + Math.imul(n + 1, 0x9e3779b9);
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}
function sample(seed: number, index: number, min: number, max: number) {
  return min + Math.floor((mix(seed, index) / 4294967296) * (max - min + 1));
}
function shade(p: Particle) {
  const k = p.kind,
    t = p.age / p.life;
  const u = k.grow === "early" ? t * (2 - t) : k.grow === "late" ? t * t : t;
  p.radius = (k.radius[0] + (k.radius[1] - k.radius[0]) * u) * p.scale;
  p.opacity = k.fade ? Math.min(1, ((1 - t) * 1000) / k.fade) : 1;
  const f = t * (k.colors.length - 1),
    i = Math.floor(f);
  const rgb = (s: string) => parseInt(s === "tint" ? p.tint : s, 16);
  const a = rgb(k.colors[i]!),
    b = rgb(k.colors[i + 1]!);
  p.color = 0;
  for (const shift of [16, 8, 0]) {
    const v = (a >> shift) & 255;
    p.color |= Math.round(v + (((b >> shift) & 255) - v) * (f - i)) << shift;
  }
}

/** One call advances one tick. repeatSamples is only for recording a seamless period. */
export function playEffect(
  table: EffectSet,
  name: string,
  options: { size?: number; seed?: number; repeatSamples?: boolean; limit?: number } = {},
) {
  const effect = table.effects[name];
  if (!effect?.emit) throw new Error("Unknown effect " + name);
  const size = effectSize.parse(options.size) / 1000,
    seed = mix(effect.seed ?? 1, options.seed ?? 0);
  const loop = effect.loop ?? 0,
    limit = options.limit ?? 8192;
  const end = effect.emit.reduce(
    (last, e) => Math.max(last, (e.at ?? 0) + Math.max(1, e.for ?? 0)),
    0,
  );
  const sources = effect.emit.map(() => ({ birth: 0, credit: 0, strip: 0 }));
  let tick = 0,
    strip = 0,
    stopped = false,
    dropped = 0;
  let live: Particle[] = [];
  return {
    stop() {
      stopped = true;
    },
    get finished() {
      return !live.length && (stopped || (!loop && tick >= end));
    },
    get dropped() {
      return dropped;
    },
    get particles() {
      return live;
    },
    step({
      position = zero,
      rotation = identity,
      velocity = zero,
      wind = zero,
      amount = 1000,
      tint = "FFFFFF",
      jumped = false,
    }: Mount = {}) {
      const next: Particle[] = [];
      const up = new Vector3(0, 1, 0).applyQuaternion(rotation.clone().invert());
      function pose(p: Particle) {
        p.center.copy(p.position);
        p.motion.copy(p.velocity);
        if (p.local) {
          p.center.applyQuaternion(rotation).add(position);
          p.motion.applyQuaternion(rotation);
          p.carried.copy(velocity);
          if (p.kind.motion !== "own") p.motion.add(velocity);
        } else {
          if (p.kind.motion === "own") p.motion.sub(p.carried);
          p.motion.addScaledVector(wind, (p.kind.wind ?? 0) / 1000);
        }
        shade(p);
      }
      function leaves(p: Particle) {
        const row = p.kind.leaves;
        if (row && p.age % row.every === 0)
          birth(
            row.kind,
            mix(p.seed, p.age),
            p.center.clone(),
            new Vector3(),
            new Vector3(),
            false,
            p.scale,
            p.childStrip,
          );
      }
      function birth(
        name: string,
        seed: number,
        point: Vector3,
        speed: Vector3,
        carried: Vector3,
        local: boolean,
        scale: number,
        stripId: number,
      ) {
        if (next.length >= limit) {
          dropped++;
          return;
        }
        const kind = table.kinds[name]!,
          vary = kind.vary ?? 0;
        const p: Particle = {
          name,
          kind,
          age: 0,
          life: sample(seed, 0, ...kind.life),
          seed,
          scale: scale * (1 + sample(seed, 1, -vary, vary) / 1000),
          tint,
          position: point,
          velocity: speed,
          carried,
          local,
          center: new Vector3(),
          motion: new Vector3(),
          radius: 0,
          opacity: 1,
          color: 0,
          strip: stripId,
          childStrip: ++strip,
        };
        pose(p);
        next.push(p);
        leaves(p);
      }
      for (const p of live) {
        const k = p.kind;
        const rise = ((k.rise ?? 0) * size) / 60;
        if (p.local) p.velocity.addScaledVector(up, rise);
        else p.velocity.y += rise;
        p.velocity.multiplyScalar(1 - (k.drag ?? 0) / 1000);
        p.carried.multiplyScalar(1 - (k.drag ?? 0) / 1000);
        p.position.addScaledVector(p.velocity, 1 / 60);
        if (!p.local) p.position.addScaledVector(wind, (k.wind ?? 0) / 60000);
        p.age++;
        if (p.age === p.life) {
          if (k.becomes) {
            if (p.local) {
              p.position.applyQuaternion(rotation).add(position);
              p.velocity.applyQuaternion(rotation).add(velocity);
              p.carried.copy(velocity);
            }
            birth(
              k.becomes,
              mix(p.seed, p.age),
              p.position,
              p.velocity,
              p.carried,
              false,
              p.scale,
              0,
            );
          }
        } else if (next.length < limit) {
          pose(p);
          next.push(p);
          leaves(p);
        } else dropped++;
      }
      const time = loop ? tick % loop : tick;
      if (!stopped)
        effect.emit.forEach((e, i) => {
          const state = sources[i]!,
            at = e.at ?? 0,
            duration = e.for ?? 0;
          if (loop && time === 0) {
            if (options.repeatSamples) state.birth = 0;
            if (!continuousStrip(e, loop)) state.strip = 0;
          }
          if (jumped) state.strip = 0;
          if (!amount) {
            state.strip = 0;
            return;
          }
          const age = time - at;
          if (age < 0 || age >= Math.max(1, duration) || age % (e.every ?? 1)) return;
          const local = e.space === "local";
          // Births of one tick spread back over the mount's path since the last scheduled tick,
          // so a fast mount leaves a line instead of a clump a tick. A particle that inherits
          // velocity would have moved along meanwhile.
          const path =
            state.strip && duration && !local
              ? ((e.every ?? 1) / 60) * (1 - (e.inherit ?? 0) / 1000)
              : 0;
          state.strip ||= ++strip;
          state.credit += (e.count ?? 1) * amount;
          const births = Math.floor(state.credit / 1000);
          state.credit %= 1000;
          for (let left = births - 1; left >= 0; left--) {
            const key = mix(mix(seed, i), state.birth++);
            const point = new Vector3(...(e.offset ?? [0, 0, 0]));
            e.area?.forEach((half, j) =>
              point.setComponent(j, point.getComponent(j) + sample(key, 2 + j, -half, half)),
            );
            point.multiplyScalar(size);
            const dir = new Vector3(...(e.dir ?? [0, 1, 0])).normalize();
            const cos =
              1 - (mix(key, 5) / 4294967296) * (1 - Math.cos(((e.spread ?? 0) * Math.PI) / 180));
            const sin = Math.sqrt(1 - cos * cos),
              az = (mix(key, 6) * Math.PI) / 2147483648;
            const speed = new Vector3(sin * Math.cos(az), cos, sin * Math.sin(az))
              .applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir))
              .multiplyScalar(size * (e.speed ? sample(key, 7, ...e.speed) : 0));
            const carried = velocity.clone().multiplyScalar((e.inherit ?? 0) / 1000);
            if (!local) {
              point
                .applyQuaternion(rotation)
                .add(position)
                .addScaledVector(velocity, (-path * left) / births);
              speed.applyQuaternion(rotation).add(carried);
            }
            birth(e.kind, key, point, speed, carried, local, size, state.strip);
          }
        });
      tick++;
      live = next;
      return live;
    },
  };
}
