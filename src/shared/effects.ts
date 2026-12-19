import { z } from "zod";
import { vector2, vector3 } from "./schema-json.ts";

export const effectName = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
export const rgb = z.string().regex(/^[0-9a-fA-F]{6}$/);
const int = (max: number, min = 0) => z.number().int().min(min).max(max);
const range = (max: number, min = 0) =>
  vector2(int(max, min)).refine(([a, b]) => a <= b, "Minimum exceeds maximum");
const every = int(600, 1);
const fraction = int(1000);
export const kindSchema = z.strictObject({
  shape: z.enum(["ball", "glow", "streak", "shard", "ribbon"]),
  colors: z
    .array(z.union([rgb, z.literal("tint")]))
    .min(2)
    .max(4),
  life: range(3600, 1),
  radius: vector2(int(10000)),
  grow: z.enum(["linear", "early", "late"]).optional(),
  vary: int(500).optional(),
  fade: fraction.optional(),
  rise: int(30000, -30000).optional(),
  drag: fraction.optional(),
  wind: fraction.optional(),
  stretch: int(30, 1).optional(),
  motion: z.enum(["world", "own"]).optional(),
  becomes: effectName.optional(),
  leaves: z.strictObject({ kind: effectName, every }).optional(),
});
const emitterSchema = z.strictObject({
  kind: effectName,
  at: int(3600).optional(),
  for: int(3600).optional(),
  every: every.optional(),
  count: int(200, 1).optional(),
  offset: vector3(int(10000, -10000)).optional(),
  area: vector3(int(10000)).optional(),
  dir: vector3(int(1000, -1000))
    .refine((v) => v.some(Boolean), "Direction must be nonzero")
    .optional(),
  spread: int(180).optional(),
  speed: range(50000).optional(),
  inherit: fraction.optional(),
  space: z.enum(["world", "local"]).optional(),
});
export const effectSchema = z.strictObject({
  emit: z.array(emitterSchema).min(1),
  loop: int(3600).optional(),
  seed: int(65535).optional(),
});
export const EFFECTS_FORMAT = "particle-effects";
export const effectSetSchema = z
  .strictObject({
    // Files saved before the format had a neutral name still read, under the new one.
    format: z.enum([EFFECTS_FORMAT, "catkit-effects"]).overwrite(() => EFFECTS_FORMAT),
    version: z.literal(1),
    kinds: z.record(effectName, kindSchema),
    effects: z.record(effectName, effectSchema),
  })
  .superRefine(({ kinds, effects }, ctx) => {
    const error = (message: string) => ctx.addIssue({ code: "custom", message });
    const seen = new Set<string>(),
      active = new Set<string>();
    function visit(name: string) {
      if (active.has(name)) return error("Spawning cycle at " + name);
      if (seen.has(name)) return;
      if (!Object.hasOwn(kinds, name)) return error("Unknown kind " + name);
      seen.add(name);
      active.add(name);
      const k = kinds[name]!;
      if (k.becomes) {
        visit(k.becomes);
        if (kinds[k.becomes]?.shape === "ribbon") error(name + " cannot become a ribbon");
      }
      if (k.leaves) visit(k.leaves.kind);
      active.delete(name);
    }
    for (const name of Object.keys(kinds)) visit(name);
    for (const [name, { emit, loop }] of Object.entries(effects)) {
      for (const e of emit) {
        visit(e.kind);
        if (loop && ((e.at ?? 0) >= loop || (e.at ?? 0) + (e.for ?? 0) > loop))
          error(name + " emitter exceeds loop");
        if (kinds[e.kind]?.shape === "ribbon" && (e.count ?? 1) !== 1)
          error(name + " ribbon needs count 1");
      }
    }
  });
export type EffectSet = z.infer<typeof effectSetSchema>;
export type Kind = z.infer<typeof kindSchema>;
export type Emitter = z.infer<typeof emitterSchema>;
export const effectEditSchema = z.strictObject({
  set: effectName.refine(
    (s) => !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(s),
    "Reserved filename",
  ),
  kinds: z.record(effectName, kindSchema).optional(),
  effects: z.record(effectName, effectSchema).optional(),
  remove: z
    .strictObject({
      kinds: z.array(effectName).optional(),
      effects: z.array(effectName).optional(),
    })
    .optional(),
  restore: z
    .string()
    .regex(/^[a-f0-9]{16}$/)
    .optional(),
});
export function effectText(table: EffectSet) {
  const rows = (items: object) =>
    Object.entries(items)
      .map(([name, row]) => JSON.stringify(name) + ":" + JSON.stringify(row))
      .join(",\n");
  return (
    `{"format":"${EFFECTS_FORMAT}","version":1,\n"kinds":{\n` +
    rows(table.kinds) +
    '},\n"effects":{\n' +
    rows(table.effects) +
    "}}\n"
  );
}

/** 100 times the size an effect is written at: something 100 m long has a hit of its own. */
export const largestEffect = 100_000;
export const effectSize = int(largestEffect).default(1000);
export function continuousStrip(e: Emitter, loop: number) {
  return (e.at ?? 0) === 0 && e.for === loop;
}

export const sceneEffectSchema = z
  .strictObject({
    set: effectEditSchema.shape.set,
    effect: effectName,
    position: vector3().optional(),
    attach: z
      .strictObject({ to: z.string().min(1), spot: z.string().regex(/^socket_.+/) })
      .optional(),
    size: effectSize.optional(),
    seed: int(65535).optional(),
    amount: fraction.optional(),
    tint: rgb.optional(),
    wind: vector3().optional(),
  })
  .refine((x) => !!x.position !== !!x.attach, "Give a position or attachment");
export type SceneEffect = z.infer<typeof sceneEffectSchema>;

export const previewSchema = z.object({
  packId: z.string().uuid(),
  set: effectEditSchema.shape.set,
  effects: z
    .array(effectName)
    .min(1)
    .max(8)
    .refine((names) => new Set(names).size === names.length, "List each effect once"),
  mount: z.enum(["still", "moving"]).default("still"),
  speed: z
    .number()
    .min(1)
    .max(10000)
    .optional()
    .describe("Fly the mount straight at this many m/s instead, seen from beside it."),
  wind: vector3().default([0, 0, 0]),
  seed: int(65535).default(0),
  amount: fraction.default(1000),
  size: effectSize,
  tint: rgb.default("FFFFFF"),
  distance: z.number().positive().optional().describe("From the camera, in metres."),
  skyFade: z.boolean().default(false),
  plain: z
    .boolean()
    .default(false)
    .describe("Hard edges on fading balls. Add skyFade to simulate a player without blending."),
});
export type PreviewOptions = z.infer<typeof previewSchema>;
export type PreviewRequest = Omit<PreviewOptions, "packId" | "set" | "effects"> & {
  table: EffectSet;
  effect: string;
  light: boolean;
};
export type PreviewResult = {
  strip: string;
  peak: Record<string, number>;
  coverage: number;
  warnings: string[];
  ticks: number[];
  distance: number;
};
export function effectRows(table: EffectSet, name: string): EffectSet {
  const effect = table.effects[name];
  if (!effect?.emit) throw new Error("Unknown effect " + name);
  const names = new Set(effect.emit.map((e) => e.kind));
  for (const key of names) {
    const k = table.kinds[key]!;
    if (k.becomes) names.add(k.becomes);
    if (k.leaves) names.add(k.leaves.kind);
  }
  return {
    format: EFFECTS_FORMAT,
    version: 1,
    effects: { [name]: effect },
    kinds: Object.fromEntries([...names].map((k) => [k, table.kinds[k]!])),
  };
}

/**
 * How many ticks an effect takes: until its last births in a pass, at most for a particle and those
 * that come from it to be gone (`tail`), and until everything of one pass is gone.
 */
export function effectSpan({ kinds, effects }: EffectSet, name: string) {
  const known = new Map<string, number>();
  const span = (kind: string): number => {
    const found = known.get(kind);
    if (found !== undefined) return found;
    const { life, becomes, leaves } = kinds[kind]!;
    const ticks = life[1] + Math.max(becomes ? span(becomes) : 0, leaves ? span(leaves.kind) : 0);
    known.set(kind, ticks);
    return ticks;
  };
  const rows = effects[name]!.emit.map((e) => ({
    births: (e.at ?? 0) + Math.max(1, e.for ?? 0),
    span: span(e.kind),
  }));
  return {
    births: Math.max(...rows.map((row) => row.births)),
    tail: Math.max(...rows.map((row) => row.span)),
    end: Math.max(...rows.map((row) => row.births + row.span)),
  };
}
