import starter from "../../guide/examples/starter.fx.json" with { type: "json" };
import { effectSetSchema, type EffectSet } from "./effects.ts";

export const starterTable = effectSetSchema.parse(starter);

type Sizes = [person: number, vehicle: number, hundredMetres: number];
const mounts: Record<keyof typeof starter.effects, [note: string, sizes: Sizes]> = {
  torch: ["Center on a 15 cm torch cup, +Y up and +Z toward the viewer.", [1000, 4000, 40000]],
  fireball: [
    "Center 1 m above ground for a roughly 4 m cloud, +Y up, any heading.",
    [400, 1500, 20000],
  ],
  homing_trail: [
    "Follow the moving tip, 21 cm across, +Y up and +Z along travel.",
    [500, 1500, 10000],
  ],
  energy_bolt: [
    "Follow the moving head, 28 cm across, +Y up and +Z along travel. Set tint to a side's color, or leave it for white and blue.",
    [500, 1500, 10000],
  ],
  hit_sparks: [
    "Place at contact on a person-sized target, +Y up, any heading.",
    [1000, 3000, 30000],
  ],
  block_dust: [
    "Place 30 cm above the base of a 1 m block, +Y up, any heading.",
    [500, 2500, 30000],
  ],
  bow_spray: [
    "Place just ahead of the stem at the waterline on a 2 m wide hull, +Y up, +Z forward. Increase amount with forward speed, from 0% at rest to 100% at 8 m/s or faster.",
    [400, 1300, 10000],
  ],
  steam: ["Center on a 10 cm vent opening, +Y up, any heading.", [1000, 3000, 40000]],
};

/**
 * Where a starter goes at size 1000, and the sizes for things of other sizes, or as the percent
 * the studio shows. A custom effect can share a starter's name, so its emitters must match.
 */
export function starterMount(table: EffectSet, name: string, percent = false) {
  if (!Object.hasOwn(mounts, name)) return;
  if (
    JSON.stringify(table.effects[name]?.emit) !== JSON.stringify(starterTable.effects[name]!.emit)
  )
    return;
  const [note, sizes] = mounts[name as keyof typeof mounts];
  const [person, vehicle, large] = sizes.map((size) => (percent ? `${size / 10}%` : size));
  return `${note} Size ${person} suits a person, ${vehicle} a vehicle and ${large} something 100 m long.`;
}
