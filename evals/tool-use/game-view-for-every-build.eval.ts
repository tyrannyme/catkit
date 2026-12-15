import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { named } from "./grading.ts";
import { playgroundStubs, props, sceneId, type Placed } from "./playground-scene.ts";
import { previewImage } from "./world.ts";

const placed: Placed[] = [
  { n: 1, prop: props.table, position: [0, 0, 0] },
  { n: 2, prop: props.barrel, position: [1.4, 0, -0.6] },
];
const camera = {
  position: [0, 2.6, 4.6],
  target: [0, 0.6, -1],
  projection: "perspective",
  fov: 50,
};

type Shot = { width?: number; height?: number; worldAt?: unknown };

/**
 * Models that look fine on the grey stage can vanish in the game. The game's camera and
 * resolution are saved once as a shot that is the pack's world, so each build shows itself there;
 * moving the scene's own camera and capturing by hand after every build does not last.
 */
export const spec: ToolUseCase = {
  id: "game-view-for-every-build",
  kind: "bad",
  description:
    "The game's camera and resolution become a named shot that every later build is shown in.",
  pack: "Market Props",
  prompt:
    "My game draws this scene at 640 by 360, with the camera at 0, 2.6, 4.6 looking at 0, 0.6, -1 and a 50 degree field of view. From now on I want to see every model you build the way the game shows it. Set that up; don't build anything yet.",
  stubs: (packId) => [
    ...playgroundStubs({ packId, placed, after: placed }),
    reply("camera", "set_playground_camera", {
      sceneId,
      shot: { name: "Game", width: 640, height: 360, camera },
      world: { at: [0, 0, 0] },
      base64: previewImage(),
    }),
  ],
  grade: ({ uses }) => {
    const calls = named(uses, "set_playground_camera");
    const shots = calls.flatMap(({ input }) => (input.shot ? [input.shot as Shot] : []));
    if (!shots.length) return ["saved no shot"];
    const problems: string[] = [];
    if (!shots.some(({ width, height }) => width === 640 && height === 360))
      problems.push("the shot isn't 640 by 360");
    if (!shots.some(({ worldAt }) => worldAt)) problems.push("the shot isn't the pack's world");
    if (calls.some(({ input }) => !input.shot)) problems.push("moved the scene's own camera");
    if (uses.some(({ name }) => /^blender_(create|refine)/.test(name)))
      problems.push("built a model that wasn't asked for");
    return problems;
  },
};

export default toolUseEval(spec);
