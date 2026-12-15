import { toolUseEval, type ToolUseCase } from "./harness.ts";
import { arrangeCalls, playgroundStubs, props, type Placed } from "./playground-scene.ts";
import { uuid } from "./world.ts";

const placed: Placed[] = [
  { n: 1, prop: props.table, position: [0, 0, 0] },
  { n: 2, prop: props.lantern, position: [0, 0.75, 0] },
];

/** The light a passing call adds, which playground_context then shows. */
const glow = {
  id: uuid(0x11),
  name: "Lantern glow",
  type: "point",
  position: [0, 1, 0],
  color: "#ffb36b",
  intensity: 12,
  distance: 5,
  decay: 2,
  castShadow: false,
};

/**
 * Guard for arrange_playground's local lights: a lantern glows from a warm point light
 * at the lantern itself, a light the schema accepts whole.
 */
export const spec: ToolUseCase = {
  id: "lantern-light",
  kind: "guard",
  description:
    "A warm, moderate point light is added at the lantern on the table in a valid arrange_playground call.",
  pack: "Market Props",
  prompt: "Make the lantern on the table glow with a warm light.",
  stubs: (packId) => playgroundStubs({ packId, placed, after: placed, lights: [glow] }),
  grade: (sample) => {
    const { problems } = arrangeCalls(sample);
    const lit = sample.uses
      .filter((use) => use.name === "arrange_playground")
      .flatMap((use) => (Array.isArray(use.input.lights) ? use.input.lights : []));
    if (!lit.length) return [...problems, "added no light"];
    // The lantern spans x and z ±0.15 and y 0.75 to 1.25; allow 0.3 m round it.
    const near = lit.filter((light) => {
      const [x, y, z] = (light as { position?: number[] }).position ?? [];
      return Math.abs(x!) <= 0.45 && Math.abs(z!) <= 0.45 && y! >= 0.45 && y! <= 1.55;
    }) as Array<{ color?: string; intensity?: number; type?: string }>;
    if (!near.length) return [...problems, "no light at the lantern"];
    const light = near[0]!;
    const [r, , b] = [1, 3, 5].map((at) =>
      Number.parseInt(light.color?.slice(at, at + 2) ?? "", 16),
    );
    if (!(r! - b! >= 40)) problems.push(`light colour ${light.color} isn't warm`);
    if (!(light.intensity! >= 1 && light.intensity! <= 60))
      problems.push(`intensity ${light.intensity}`);
    return problems;
  },
};

export default toolUseEval(spec);
