import starter from "../../guide/examples/starter.fx.json" with { type: "json" };
import { effectSetSchema, type EffectSet } from "./effects.ts";

export const starterTable = effectSetSchema.parse(starter);

const mounts: Record<keyof typeof starter.effects, string> = {
  torch: "Center on a 15 cm torch cup, +Y up and +Z toward the viewer.",
  fireball: "Center 1 m above ground for a roughly 4 m cloud, +Y up, any heading.",
  homing_trail: "Follow the moving tip, 21 cm across, +Y up and +Z along travel.",
  energy_bolt: "Follow the moving head, 28 cm across, +Y up and +Z along travel.",
  hit_sparks: "Place at contact on a person-sized target, +Y up, any heading.",
  block_dust: "Place 30 cm above the base of a 1 m block, +Y up, any heading.",
  bow_spray:
    "Place just ahead of the stem at the waterline on a 2 m wide hull, +Y up, +Z forward. Increase amount with forward speed, from 0% at rest to 100% at 8 m/s or faster.",
  steam: "Center on a 10 cm vent opening, +Y up, any heading.",
};

// A custom effect can share a starter name. Only suggest a mount for matching emitters.
export function starterMount(table: EffectSet, name: string) {
  if (!Object.hasOwn(mounts, name)) return;
  if (
    JSON.stringify(table.effects[name]?.emit) === JSON.stringify(starterTable.effects[name]!.emit)
  )
    return mounts[name as keyof typeof mounts];
}
