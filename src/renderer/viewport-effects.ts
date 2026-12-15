import { Vector3, Quaternion, type Camera, type Object3D, type Scene } from "three";
import {
  effectSetSchema,
  effectSpan,
  type EffectSet,
  type SceneEffect,
} from "../shared/effects.ts";
import { playEffect } from "../shared/effect-player.ts";
import type { Pack } from "../shared/pack.ts";
import { viewportHost } from "./viewport-host.ts";
import { effectDrawing } from "./effect-drawing.ts";

/** How far ahead of a film an effect starts at most, so that it is in full swing: a minute. */
const longestWarmUp = 3600;
/** The longest film, 30 seconds. */
const longestFilm = 1800;

/**
 * How an effect plays in a film of so many ticks. It starts `start` ticks from the film's first
 * frame, ahead of it when it loops, so that the film opens on it in full swing. In a loop film an
 * effect that plays once plays once in each pass. `joins` is whether the last tick runs into the
 * first.
 */
export function filmedEffect(
  table: EffectSet,
  name: string,
  amount: number,
  film: { ticks: number; loop: boolean },
): { table: EffectSet; start: number; joins: boolean } {
  const effect = table.effects[name]!;
  const { births, tail } = effectSpan(table, name);
  const period = effect.loop || (film.loop && births <= film.ticks ? film.ticks : 0);
  if (!period) return { table, start: 0, joins: false };
  const played = effect.loop
    ? table
    : { ...table, effects: { [name]: { ...effect, loop: period } } };
  const start = -Math.ceil(Math.min(tail, longestWarmUp) / period) * period;
  // An amount that leaves part of a birth over at the end of a pass makes the next one differ.
  const whole = effect.emit.every(
    (e) =>
      (Math.ceil(Math.max(1, e.for ?? 0) / (e.every ?? 1)) * (e.count ?? 1) * amount) % 1000 === 0,
  );
  return {
    table: played,
    start,
    joins: film.loop && film.ticks % period === 0 && whole && tail <= longestWarmUp,
  };
}

/** Says which effects don't loop in step with a film, and a length near its own at which all do. */
function outOfStep(loops: Map<string, number>, ticks: number): string[] {
  const names = [...loops].filter(([, loop]) => ticks % loop).map(([name]) => name);
  if (!names.length) return [];
  const divisor = (a: number, b: number): number => (b ? divisor(b, a % b) : a);
  const shared = [...loops.values()].reduce((a, b) => (a * b) / divisor(a, b));
  const better = Math.max(1, Math.round(ticks / shared)) * shared;
  const shown = `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
  return [
    `Effects that don't loop in step with the film fade from its end into its start: ${shown}.${better <= longestFilm ? ` A film of ${Number((better / 60).toFixed(2))} seconds needs no fade for them.` : ""}`,
  ];
}

/** Where an effect sits, in millimetres. */
type Seat = { position: Vector3; rotation: Quaternion };

/** What a film has to do for the effects in its scene. */
export interface FilmedEffects {
  /** Seconds they have to run before the film's first frame. */
  warm: number;
  /** Whether a loop's last frame runs into its first. */
  joins: boolean;
  notes: string[];
}

export function viewportEffects(
  world: Scene,
  root: (id: string) => Object3D | undefined,
  invalidate: () => void,
) {
  let key = "",
    pending = false,
    /** The time of tick 0, or null until the first frame. */
    started: number | null = null;
  let players: {
    drawing: ReturnType<typeof effectDrawing>;
    row: SceneEffect;
    table: EffectSet;
    player: ReturnType<typeof playEffect>;
    start: number;
    joins: boolean;
    seat: Seat | null;
    velocity: Vector3;
  }[] = [];
  /** The last tick played. */
  let frame = -Infinity;
  let filmed: { ticks: number; loop: boolean } | null = null;

  const restart = () => {
    frame = -Infinity;
    started = filmed ? 0 : null;
    for (const item of players) {
      const { row, table } = item;
      const plan = filmed
        ? filmedEffect(table, row.effect, row.amount ?? 1000, filmed)
        : { table, start: 0, joins: false };
      Object.assign(item, {
        player: playEffect(plan.table, row.effect, {
          seed: row.seed ?? 0,
          size: row.size ?? 1000,
          repeatSamples: plan.joins,
        }),
        start: plan.start,
        joins: plan.joins,
        seat: null,
        velocity: new Vector3(),
      });
    }
  };
  const seatOf = ({ attach, position }: SceneEffect): Seat | null => {
    if (!attach)
      return {
        position: new Vector3(...position!).multiplyScalar(1000),
        rotation: new Quaternion(),
      };
    const parent = root(attach.to);
    const spot = parent?.visible ? parent.getObjectByName(attach.spot) : null;
    // Between the frames that a film draws nothing else brings a moved object's parts along.
    if (filmed && spot) parent!.updateWorldMatrix(true, true);
    return spot
      ? {
          position: spot.getWorldPosition(new Vector3()).multiplyScalar(1000),
          rotation: spot.getWorldQuaternion(new Quaternion()),
        }
      : null;
  };

  /**
   * Plays every tick up to `time`, which in a film counts from its first frame; a time before the
   * last one starts the effects again. Outside a film a long pause is skipped, and only the mount's
   * place is known. In a film the mounts move evenly between its frames. `again` says that a loop
   * has just gone back to its start, where a mount on an open path jumps: it didn't fly back, so
   * nothing is born or drawn along the way.
   */
  const play = (time: number, again = false) => {
    // A frame's time is a fraction, which may come out just under the tick it stands for.
    const tickAt = () => Math.floor((time - (started ??= time)) * 60 + 1e-6);
    let target = tickAt();
    if (target < frame) {
      restart();
      target = tickAt();
    }
    if (target === frame) return;
    for (const item of players) {
      const { row, player, start, velocity } = item;
      const seat = seatOf(row);
      const from = filmed && item.seat;
      item.seat = seat;
      if (!seat || player.finished) continue;
      const steps = target - frame;
      let jumped = false;
      if (from) {
        const moved = seat.position.clone().sub(from.position);
        const expected = velocity.clone().multiplyScalar(steps / 60);
        jumped = again && moved.distanceTo(expected) > expected.length() / 2 + 50;
        if (jumped) {
          from.position.copy(seat.position).sub(expected);
          from.rotation.copy(seat.rotation);
        } else velocity.copy(moved).multiplyScalar(60 / steps);
      }
      const mount = {
        wind: new Vector3(...(row.wind ?? [0, 0, 0])),
        amount: row.amount ?? 1000,
        tint: row.tint ?? "FFFFFF",
        velocity,
      };
      const first = Math.max(frame + 1, start, filmed ? -Infinity : target - 119);
      for (let tick = first; tick <= target; tick++) {
        const part = from ? (tick - frame) / steps : 1;
        player.step({
          ...mount,
          position: from ? from.position.clone().lerp(seat.position, part) : seat.position,
          rotation: from ? from.rotation.clone().slerp(seat.rotation, part) : seat.rotation,
          jumped: jumped && tick === first,
        });
      }
    }
    frame = target;
  };

  return {
    update(pack: Pack, rows: SceneEffect[] = []) {
      const sets = new Map(pack.effectSets?.map((s) => [s.name, s.version]));
      const next = JSON.stringify([pack.id, rows, rows.map((r) => sets.get(r.set))]);
      if (key === next) return;
      key = next;
      players.forEach((p) => p.drawing.dispose());
      players = [];
      pending = !!rows.length;
      if (!pending) return;
      const tables = new Map(
        [...new Set(rows.map((r) => r.set))].map((name) => [
          name,
          viewportHost()
            .readAssetBytes(pack.id, `effects/versions/${name}/${sets.get(name)}.fx.json`)
            .then((bytes) => effectSetSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))),
        ]),
      );
      void Promise.all(rows.map(async (row) => ({ row, table: (await tables.get(row.set))! })))
        .then((result) => {
          if (next !== key) return;
          players = result.map(({ row, table }) => ({
            row,
            table,
            drawing: effectDrawing(world),
            player: playEffect(table, row.effect),
            start: 0,
            joins: false,
            seat: null,
            velocity: new Vector3(),
          }));
          restart();
        })
        .catch(console.error)
        .finally(() => {
          if (next === key) {
            pending = false;
            invalidate();
          }
        });
    },
    pending: () => pending,
    moving: () => players.some((p) => !p.player.finished),
    /**
     * Makes the effects ready for a film, which `play` then takes from frame to frame, or puts them
     * back on the viewport's clock with null.
     */
    film(film: { seconds: number; loop: boolean } | null): FilmedEffects | null {
      filmed = film && { ticks: Math.round(film.seconds * 60), loop: film.loop };
      // Particles at one depth are drawn in the order their meshes were made. New ones for each
      // film make that the same every time.
      if (filmed)
        for (const item of players) {
          item.drawing.dispose();
          item.drawing = effectDrawing(world);
        }
      restart();
      if (!filmed || !players.length) return null;
      const loops = players.flatMap(({ row, table }) => {
        const { loop } = table.effects[row.effect]!;
        return loop ? [[row.effect, loop] as const] : [];
      });
      return {
        warm: -Math.min(...players.map(({ start }) => start)) / 60,
        joins: players.every(({ joins }) => joins),
        notes: filmed.loop ? outOfStep(new Map(loops), filmed.ticks) : [],
      };
    },
    play,
    tick(time: number, camera: Camera) {
      if (!players.length) return;
      if (!filmed) play(time);
      for (const { seat, player, drawing } of players)
        drawing.draw(seat ? player.particles : [], camera);
    },
    dispose() {
      key = "";
      players.forEach((p) => p.drawing.dispose());
      players = [];
    },
  };
}
