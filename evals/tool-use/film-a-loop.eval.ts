import { reply, toolUseEval, type ToolUseCase } from "./harness.ts";
import { named } from "./grading.ts";
import { objectId, playgroundStubs, props, sceneId, type Placed } from "./playground-scene.ts";
import { previewImage } from "./world.ts";

const placed: Placed[] = [
  { n: 1, prop: props.table, position: [0, 0, 0] },
  { n: 2, prop: props.lantern, position: [0.3, 0.75, 0] },
];

type Film = {
  seconds: number;
  loop?: boolean;
  orbit?: number;
  cameraKeys?: { position: number[] }[];
  objects?: { objectId?: string; path?: number[][]; closed?: boolean }[];
};

const film = { seconds: 4, fps: 20, frames: 80, width: 480, height: 270, seam: { changed: 0 } };

/** Whether a row of points ends where it starts. */
const meets = (points: number[][] = []) =>
  points.length > 2 &&
  points[0]!.every((value, axis) => Math.abs(value - points.at(-1)![axis]!) < 0.01);

/**
 * A film is what moves during one shot, kept with the shot, then captured as a file. Moving the
 * scene's own objects and camera and capturing stills makes no film.
 */
export const spec: ToolUseCase = {
  id: "film-a-loop",
  kind: "bad",
  description:
    "A looping GIF of a scene is a shot's film, whose camera and object end as they start.",
  pack: "Market Props",
  prompt:
    "Make a looping GIF of this scene for my store page, 4 seconds at 480 by 270: the camera goes once around the table while the lantern floats in a circle above it.",
  stubs: (packId) => [
    ...playgroundStubs({ packId, placed, after: placed }),
    reply("camera", "set_playground_camera", {
      sceneId,
      shot: { name: "Turn", width: 480, height: 270 },
      film,
      base64: previewImage(),
    }),
    reply("capture", "capture_playground", {
      film: { shot: "Turn", path: "films/turn.gif", megabytes: 1.2 },
      ...film,
      base64: previewImage(),
    }),
  ],
  grade: ({ uses }) => {
    const shots = named(uses, "set_playground_camera").flatMap(({ input }) =>
      input.shot ? [input.shot as { width?: number; height?: number; film?: Film }] : [],
    );
    const set = shots.findLast((shot) => shot.film)?.film;
    if (!set) return ["set no film"];
    const problems: string[] = [];
    if (set.seconds !== 4) problems.push(`the film takes ${set.seconds} seconds`);
    if (!set.loop) problems.push("the film doesn't loop");
    if (Math.abs(set.orbit ?? 0) !== 360 && !meets(set.cameraKeys?.map((key) => key.position)))
      problems.push("the camera doesn't end where it starts");
    const lantern = set.objects?.find((item) => item.objectId === objectId(2));
    if (!lantern?.path) problems.push("the lantern has no path");
    else if (!lantern.closed && !meets(lantern.path)) problems.push("the lantern's path is open");
    const captures = named(uses, "capture_playground").filter(({ input }) => input.shot);
    if (!captures.some(({ input }) => input.format === "gif")) problems.push("saved no GIF");
    const sized = [
      ...shots,
      ...captures.map(({ input }) => input as { width?: number; height?: number }),
    ];
    if (!sized.some(({ width, height }) => width === 480 && height === 270))
      problems.push("the film isn't 480 by 270");
    if (named(uses, "arrange_playground").length) problems.push("changed the scene itself");
    return problems;
  },
};

export default toolUseEval(spec);
